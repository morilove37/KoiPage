import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { currentTranslate } from "@/lib/i18n";

interface ErrorBoundaryProps {
  children: ReactNode;
  /** Shown in the fallback so the user knows which part of the app failed. */
  label?: string;
  /**
   * 路由键（通常是 pathname）。变化时若边界正停留在错误兜底，下一次渲染
   * 自动重试子树；等同于旧版在外层用 `key={pathname}` 强制重挂载的效果，
   * 但不会连带重建整个外壳 DOM。
   */
  resetKey?: string | number;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Keeps one broken panel from taking the whole window down with it.
 *
 * React unmounts the entire tree when a render throws and nothing catches it,
 * which is exactly the "点进去白茫茫一片" failure mode: a single bad component
 * (an infinite effect loop, a malformed option list) turns the app into a blank
 * window with no way back. This boundary keeps the shell — sidebar, navigation,
 * other routes — and renders the failure in place.
 *
 * Kept dependency-free on purpose: `error.ts` here imports nothing, so a
 * failure in the component tree can never cascade into the fallback itself.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The console is the only sink available inside a WebView.
    console.error("[error-boundary]", this.props.label ?? "page", error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private reset = (): void => {
    this.setState({ error: null });
  };

  private reload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    // class 组件不能用 hook，所以走非 hook 的 currentTranslate：它在渲染时读一次
    // store，拿到的是当前语言。兜底界面只在崩溃时出现，不需要随语言切换实时重渲染
    // （切换语言本身会让整棵树重渲染，边界自然也会重新取文案）。
    const t = currentTranslate;
    return (
      <div className="flex h-full flex-col items-start gap-3 p-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-base font-semibold">
            {t("ui.errorTitle", { label: this.props.label ?? t("ui.errorPage") })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("ui.errorDescription")}
          </p>
        </div>

        <pre className="max-h-60 w-full overflow-auto rounded-md border border-border bg-card p-3 text-xs text-muted-foreground [.glass_&]:bg-[hsl(var(--glass-strong))] [.glass_&]:backdrop-blur-2xl">
          {error.message || String(error)}
        </pre>

        <div className="flex items-center gap-2">
          <Button onClick={this.reset}>{t("common.retry")}</Button>
          <Button variant="outline" onClick={this.reload}>
            {t("ui.reload")}
          </Button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
