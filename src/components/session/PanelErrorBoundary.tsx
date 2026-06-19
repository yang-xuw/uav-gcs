import { Component, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  fallbackLabel?: string;
}

interface State {
  hasError: boolean;
  message: string | null;
}

export default class PanelErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: null,
  };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Unknown panel error',
    };
  }

  componentDidCatch(error: unknown) {
    console.error('Session panel crashed:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full items-center justify-center text-center text-xs text-slate-500">
          <div>
            <div>{this.props.fallbackLabel ?? 'Panel failed to render.'}</div>
            {this.state.message && (
              <div className="mt-1 text-[10px] text-slate-600">{this.state.message}</div>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
