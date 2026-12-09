import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] dark:bg-[#0B0D10] text-[#111827] dark:text-[#F4F5F7] p-6">
          <div className="max-w-md w-full rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#12151A] p-6 space-y-4">
            <h1 className="font-display text-lg font-semibold">LiteM encountered an issue</h1>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-rose-600 text-white hover:bg-rose-500 transition-colors"
            >
              Reload LiteM
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
