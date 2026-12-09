import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || "Unexpected rendering error." };
  }

  componentDidUpdate(prevProps: Props): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: "" });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("SignalDesk panel boundary caught error:", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-2xl border border-red-300 bg-red-50 p-6 text-sm text-[#111111]"
        >
          <div className="flex items-center gap-2 font-bold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Workspace View Recovered From Error
          </div>
          <p className="text-xs text-[#595959]">{this.state.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: "" })}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#111111] px-4 py-1.5 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry View
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
