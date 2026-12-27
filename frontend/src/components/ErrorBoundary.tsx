import { Component, type ErrorInfo, type ReactNode } from 'react';

type ErrorBoundaryProps = {
  children: ReactNode;
};

type ErrorBoundaryState = {
  hasError: boolean;
};

/**
 * 全局渲染错误兜底：捕获子树渲染期未处理的异常，避免整页白屏、连返回键都消失。
 * 应用资源为本地打包，`location.reload()` 不依赖网络，可在离线 / 弱网下安全恢复到干净状态。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary] 渲染出错', error, info.componentStack);
  }

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--ps-bg)] p-8 text-center text-[var(--ps-ink)]"
      >
        <p className="font-display text-lg font-semibold">页面出了点问题</p>
        <p className="max-w-xs text-sm leading-6 text-[var(--ps-ink-secondary)]">
          已停在安全状态。重新加载即可恢复，无需联网。
        </p>
        <button
          type="button"
          onClick={this.handleReload}
          className="ps-btn-primary mt-2 px-6 py-2.5 text-sm"
        >
          重新加载
        </button>
      </div>
    );
  }
}
