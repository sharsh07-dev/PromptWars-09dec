import asyncio
import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AuditLog, Company, Document, EvidenceChunk, Forecast, ResearchRun, Source
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.evidence_engine import compute_text_embedding
from app.services.forecast_engine import ForecastComputationResult, compute_walkforward_forecast


class ForecastService:
    """Commits immutable calibrated forecasts and evaluates matured outcomes."""

    def __init__(self, market_provider: NSEMarketDataProvider | None = None) -> None:
        """Initialize the forecast service with an optional market data provider."""
        self.market_provider = market_provider or NSEMarketDataProvider()

    async def _persist_forecast_evidence(
        self,
        db: AsyncSession,
        *,
        sym: str,
        company_id: uuid.UUID | None,
        run_id: uuid.UUID | None,
        stock_candles_count: int,
        index_rows_count: int,
        comp: ForecastComputationResult,
    ) -> dict[str, Any]:
        """Persist SHA-256 hashed NSE MCP dataset evidence for an immutable forecast."""
        retrieved_at = datetime.now(UTC)
        src_res = await db.execute(
            select(Source).where(
                Source.source_type == "market_data",
                Source.publisher == "NSE Bhavcopy MCP",
                Source.domain == "mcp.nseindia.in",
            )
        )
        src = src_res.scalar_one_or_none()
        if src is None:
            src = Source(
                source_type="market_data",
                publisher="NSE Bhavcopy MCP",
                domain="mcp.nseindia.in",
                reliability_tier="primary",
            )
            db.add(src)
            await db.flush()

        series_payload = {
            "symbol": sym,
            "benchmark": comp.benchmark,
            "base_trade_date": comp.base_trade_date.isoformat() if comp.base_trade_date else None,
            "base_stock_close": comp.base_stock_close,
            "base_benchmark_close": comp.base_benchmark_close,
            "stock_candles_count": stock_candles_count,
            "index_rows_count": index_rows_count,
            "features": comp.features,
        }
        doc_hash = hashlib.sha256(json.dumps(series_payload, sort_keys=True, default=str).encode()).hexdigest()
        doc_title = f"{sym} vs {comp.benchmark} 18M Historical OHLCV & Walk-Forward Calibration Dataset"
        doc_url = "https://mcp.nseindia.in/bhavcopy/cm/mcp"
        wf_sample = comp.walkforward_metrics.sample_count if comp.walkforward_metrics else 0
        wf_brier = comp.walkforward_metrics.brier_score if comp.walkforward_metrics else None
        passage = (
            f"NSE Bhavcopy MCP aligned {stock_candles_count} {sym} trading sessions and {index_rows_count} "
            f"{comp.benchmark} sessions up to {comp.base_trade_date} (Base Close ₹{comp.base_stock_close}, "
            f"{comp.benchmark} {comp.base_benchmark_close}). Walk-forward n={wf_sample}, Brier={wf_brier}."
        )

        f_doc = Document(
            company_id=company_id,
            source_id=src.id,
            run_id=run_id,
            symbol=sym,
            source_type="market_data",
            publisher="NSE Bhavcopy MCP",
            title=doc_title,
            document_url=doc_url,
            document_hash=doc_hash,
            reporting_period=comp.base_trade_date.isoformat() if comp.base_trade_date else None,
            retrieved_at=retrieved_at,
            raw_text=json.dumps(series_payload, default=str),
            metadata_json={"model_version": comp.model_version},
            status="ingested",
        )
        db.add(f_doc)
        await db.flush()

        f_ev_code = "EV_FCAST_001"
        f_chunk = EvidenceChunk(
            document_id=f_doc.id,
            run_id=run_id,
            symbol=sym,
            evidence_code=f_ev_code,
            chunk_index=0,
            page_number=1,
            section="Walk-Forward Historical Calibration Series",
            exact_excerpt=passage,
            structured_data=series_payload,
            embedding_vector=compute_text_embedding(passage),
            verification_status="verified_source",
        )
        db.add(f_chunk)
        await db.flush()

        return {
            "evidence_code": f_ev_code,
            "document_id": str(f_doc.id),
            "document_title": doc_title,
            "document_url": doc_url,
            "document_hash": doc_hash,
            "publisher": "NSE Bhavcopy MCP",
            "page_number": 1,
            "section": "Walk-Forward Historical Calibration Series",
            "passage": passage,
            "retrieved_at": retrieved_at.isoformat(),
        }

    async def commit_forecast(
        self,
        db: AsyncSession,
        *,
        symbol: str,
        run_id: uuid.UUID | None = None,
        supporting_evidence: list[str] | None = None,
    ) -> dict[str, Any]:
        """Compute, cite, and persist an immutable walk-forward probabilistic forecast."""
        sym = symbol.strip().upper()
        stock_hist, index_rows = await asyncio.gather(
            self.market_provider.get_history(sym, months=18),
            self.market_provider.get_index_history("NIFTY 50", months=18),
        )

        company = (await db.execute(select(Company).where(Company.symbol == sym))).scalar_one_or_none()
        ev_ids = list(supporting_evidence or [])
        if run_id and not ev_ids:
            run_row = (await db.execute(select(ResearchRun).where(ResearchRun.id == run_id))).scalar_one_or_none()
            if run_row and run_row.judge_decision_json:
                ev_ids = (run_row.judge_decision_json.get("judge") or {}).get("evidence_ids") or []

        comp = compute_walkforward_forecast(
            symbol=sym,
            stock_candles=stock_hist.candles,
            index_rows=index_rows,
        )
        base_citation = await self._persist_forecast_evidence(
            db,
            sym=sym,
            company_id=company.id if company else None,
            run_id=run_id,
            stock_candles_count=len(stock_hist.candles),
            index_rows_count=len(index_rows),
            comp=comp,
        )

        all_ev_ids = list(dict.fromkeys([base_citation["evidence_code"], *ev_ids]))[:12]
        row = Forecast(
            run_id=run_id,
            company_id=company.id if company else None,
            symbol=sym,
            direction=comp.direction,
            probability_outperform=comp.probability_outperform,
            benchmark=comp.benchmark,
            horizon_trading_days=comp.horizon_trading_days,
            horizon_label=comp.horizon_label,
            headline=comp.headline,
            base_stock_close=comp.base_stock_close,
            base_benchmark_close=comp.base_benchmark_close,
            base_trade_date=comp.base_trade_date,
            evaluation_date=comp.evaluation_date,
            model_version=comp.model_version,
            calibration_status=comp.calibration_status,
            walkforward_metrics_json={
                **(comp.walkforward_metrics.model_dump(mode="json") if comp.walkforward_metrics else {}),
                "citations": [base_citation],
            },
            features_json=comp.features,
            target_range_json=comp.target_range.model_dump(mode="json") if comp.target_range else None,
            supporting_evidence=all_ev_ids,
            assumptions=comp.assumptions,
            outcome_status="pending",
        )
        db.add(row)
        await db.flush()

        db.add(
            AuditLog(
                event_type="forecast_committed",
                severity="info",
                actor="forecast_service",
                symbol=sym,
                message=comp.headline,
                details={
                    "forecast_id": str(row.id),
                    "run_id": str(run_id) if run_id else None,
                    "direction": comp.direction,
                    "probability_outperform": comp.probability_outperform,
                    "calibration_status": comp.calibration_status,
                },
            )
        )
        await db.commit()
        await db.refresh(row)
        return self._serialize_forecast(row)

    def _serialize_forecast(self, f: Forecast) -> dict[str, Any]:
        wf_raw = dict(f.walkforward_metrics_json or {})
        citations = wf_raw.pop("citations", [])
        wf_clean = wf_raw if "sample_count" in wf_raw else None
        return {
            "forecast_id": str(f.id),
            "run_id": str(f.run_id) if f.run_id else None,
            "symbol": f.symbol,
            "direction": f.direction,
            "probability_outperform": f.probability_outperform,
            "benchmark": f.benchmark,
            "horizon_trading_days": f.horizon_trading_days,
            "horizon_label": f.horizon_label,
            "headline": f.headline,
            "base_stock_close": f.base_stock_close,
            "base_benchmark_close": f.base_benchmark_close,
            "base_trade_date": f.base_trade_date.isoformat() if f.base_trade_date else None,
            "evaluation_date": f.evaluation_date.isoformat(),
            "model_version": f.model_version,
            "calibration_status": f.calibration_status,
            "walkforward_metrics": wf_clean,
            "target_range": f.target_range_json,
            "features": f.features_json,
            "supporting_evidence": f.supporting_evidence,
            "citations": citations,
            "assumptions": f.assumptions,
            "outcome_status": f.outcome_status,
            "actual_stock_return_pct": f.actual_stock_return_pct,
            "actual_benchmark_return_pct": f.actual_benchmark_return_pct,
            "actual_excess_return_pct": f.actual_excess_return_pct,
            "resolved_at": f.resolved_at.isoformat() if f.resolved_at else None,
            "created_at": f.created_at.isoformat(),
        }

    async def list_forecasts(self, db: AsyncSession, symbol: str | None = None) -> list[dict[str, Any]]:
        """List recent probabilistic forecasts, optionally filtered by NSE symbol."""
        stmt = select(Forecast).order_by(Forecast.created_at.desc()).limit(50)
        if symbol:
            stmt = stmt.where(Forecast.symbol == symbol.strip().upper())
        res = await db.execute(stmt)
        return [self._serialize_forecast(f) for f in res.scalars().all()]

    async def get_forecast(self, db: AsyncSession, forecast_id: uuid.UUID) -> dict[str, Any] | None:
        """Fetch a persisted forecast record by UUID."""
        res = await db.execute(select(Forecast).where(Forecast.id == forecast_id))
        f = res.scalar_one_or_none()
        return self._serialize_forecast(f) if f else None

    async def get_performance(self, db: AsyncSession) -> dict[str, Any]:
        """Compute aggregate realized and walk-forward Brier/accuracy metrics."""
        res = await db.execute(select(Forecast).order_by(Forecast.created_at.desc()))
        all_rows = res.scalars().all()
        resolved = [
            f
            for f in all_rows
            if f.outcome_status in {"resolved_outperformed", "resolved_underperformed"}
            and f.probability_outperform is not None
        ]
        calibrated_all = [f for f in all_rows if f.walkforward_metrics_json]

        live_brier = None
        live_hit_rate = None
        if resolved:
            sq_errs = []
            hits = 0
            for f in resolved:
                y = 1.0 if f.outcome_status == "resolved_outperformed" else 0.0
                p = float(f.probability_outperform or 0.5)
                sq_errs.append((p - y) ** 2)
                if (p >= 0.5 and y == 1.0) or (p < 0.5 and y == 0.0):
                    hits += 1
            live_brier = round(sum(sq_errs) / len(sq_errs), 4)
            live_hit_rate = round(hits / len(resolved), 4)

        wf_briers = [
            float(wf["brier_score"])
            for f in calibrated_all
            for wf in [f.walkforward_metrics_json]
            if isinstance(wf, dict) and "brier_score" in wf
        ]
        wf_hits = [
            float(wf["hit_rate"])
            for f in calibrated_all
            for wf in [f.walkforward_metrics_json]
            if isinstance(wf, dict) and "hit_rate" in wf
        ]

        return {
            "total_forecasts": len(all_rows),
            "pending_forecasts": sum(1 for f in all_rows if f.outcome_status == "pending"),
            "resolved_forecasts": len(resolved),
            "live_brier_score": live_brier,
            "live_hit_rate": live_hit_rate,
            "avg_walkforward_brier_score": round(sum(wf_briers) / len(wf_briers), 4) if wf_briers else None,
            "avg_walkforward_hit_rate": round(sum(wf_hits) / len(wf_hits), 4) if wf_hits else None,
            "checked_at": datetime.now(UTC).isoformat(),
        }

    async def evaluate_matured_forecasts(self, db: AsyncSession) -> dict[str, Any]:
        """Evaluate any pending forecasts whose evaluation_date has arrived against real NSE prices."""
        res = await db.execute(select(Forecast).where(Forecast.outcome_status == "pending"))
        pending = list(res.scalars().all())
        if not pending:
            return {"evaluated_count": 0, "resolved_ids": []}

        index_rows = await self.market_provider.get_index_history("NIFTY 50", months=12)
        index_by_date = {
            str(r["date"]): float(r["close"])
            for r in index_rows
            if r.get("date") and r.get("close")
        }
        sorted_idx_dates = sorted(index_by_date.keys())
        latest_idx_date = sorted_idx_dates[-1] if sorted_idx_dates else None

        resolved_ids: list[str] = []
        by_symbol_cache: dict[str, dict[str, float]] = {}

        for f in pending:
            eval_iso = f.evaluation_date.isoformat()
            if not latest_idx_date or latest_idx_date < eval_iso:
                continue
            if f.base_stock_close is None or f.base_benchmark_close is None:
                continue

            if f.symbol not in by_symbol_cache:
                hist = await self.market_provider.get_history(f.symbol, months=12)
                by_symbol_cache[f.symbol] = {
                    c.trade_date.isoformat(): float(c.close) for c in hist.candles
                }

            stock_map = by_symbol_cache[f.symbol]
            # Find first available trading date >= evaluation_date
            stock_eval_dates = [d for d in sorted(stock_map.keys()) if d >= eval_iso]
            idx_eval_dates = [d for d in sorted_idx_dates if d >= eval_iso]
            if not stock_eval_dates or not idx_eval_dates:
                continue

            end_stock = stock_map[stock_eval_dates[0]]
            end_bench = index_by_date[idx_eval_dates[0]]

            stock_ret = ((end_stock - f.base_stock_close) / f.base_stock_close) * 100.0
            bench_ret = ((end_bench - f.base_benchmark_close) / f.base_benchmark_close) * 100.0
            excess_ret = stock_ret - bench_ret

            f.actual_stock_return_pct = round(stock_ret, 2)
            f.actual_benchmark_return_pct = round(bench_ret, 2)
            f.actual_excess_return_pct = round(excess_ret, 2)
            f.outcome_status = "resolved_outperformed" if excess_ret > 0 else "resolved_underperformed"
            f.resolved_at = datetime.now(UTC)
            resolved_ids.append(str(f.id))

        if resolved_ids:
            db.add(
                AuditLog(
                    event_type="forecasts_evaluated",
                    severity="info",
                    actor="forecast_service",
                    message=f"Evaluated {len(resolved_ids)} matured forecast(s) against NSE outcomes.",
                    details={"resolved_ids": resolved_ids},
                )
            )
            await db.commit()

        return {"evaluated_count": len(resolved_ids), "resolved_ids": resolved_ids}
