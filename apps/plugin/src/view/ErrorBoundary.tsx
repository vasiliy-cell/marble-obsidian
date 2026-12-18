// Generic subsystem error boundary (docs/client/Client.md, "Error
// isolation": "Subsystem failures never crash the app (Principle 5). If
// chat fails, the Canvas keeps working... If review crashes, the Canvas
// stays editable."). React only offers subtree isolation from an uncaught
// render error through a class component's componentDidCatch /
// getDerivedStateFromError — there is no hook equivalent — so this is the
// one class component in the codebase, by necessity rather than style.
//
// Deliberately not reused for storage/network failures: those are already
// caught at their own layer (services/*, api/sse.ts's consumeSseStream
// never throws) and surfaced as Chat messages or return values, not as
// thrown render errors. This boundary only exists to stop an *uncaught*
// error thrown while rendering one subsystem's own components from
// unmounting the whole React root, which is React's default behavior with
// no boundary present.
import { Component, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Subsystem name shown in the fallback UI and logged to the console
   * (e.g. "Chat", "Review") — matches Client.md's own subsystem names. */
  label: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error(`[marble] ${this.props.label} failed and was isolated from the rest of the app.`, error);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="marble-error-boundary" data-boundary={this.props.label} style={{ padding: 12 }}>
        <p className="marble-error-boundary__message">{this.props.label} isn&apos;t working right now.</p>
        <button type="button" className="marble-error-boundary__retry" onClick={this.handleRetry}>
          Retry
        </button>
      </div>
    );
  }
}
