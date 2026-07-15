import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Application shell crashed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <main className="fixed inset-0 flex items-center justify-center bg-slate-950 px-6 text-slate-100">
        <div className="w-[520px] max-w-full rounded-xl border border-red-900/70 bg-slate-900 p-6 shadow-2xl shadow-black/40">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-950/50 text-red-300">
            <AlertTriangle size={21} />
          </span>
          <h1 className="mt-4 text-lg font-semibold">The interface encountered an error</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Session workers remain isolated in the backend. Try rendering the interface again.
          </p>
          <pre className="plot-scrollbar mt-4 max-h-36 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] leading-5 text-red-300">
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-emerald-700 px-3 text-xs font-medium text-emerald-50 transition-colors hover:bg-emerald-600"
          >
            <RefreshCw size={14} />
            Try Again
          </button>
        </div>
      </main>
    );
  }
}
