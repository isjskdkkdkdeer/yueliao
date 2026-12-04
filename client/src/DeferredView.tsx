import { Component, Suspense, type ReactNode } from "react";
import { t } from "./i18n";

export function ViewLoading({ overlay = false }: { overlay?: boolean }) {
  return (
    <div
      role="status"
      className={`grid min-h-32 place-items-center gap-2 text-sm text-[var(--dim)] ${overlay ? "absolute inset-0 z-40 bg-[var(--bg)]" : "relative flex-1"}`}
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-[var(--hairline)] border-t-[var(--accent)] motion-safe:animate-spin" />
        {t("正在加载页面…")}
      </div>
    </div>
  );
}

class ViewBoundary extends Component<{ children: ReactNode; overlay: boolean }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <div
          role="alert"
          className={`flex min-h-40 flex-col items-center justify-center gap-3 px-6 text-center ${this.props.overlay ? "absolute inset-0 z-40 bg-[var(--bg)]" : "relative flex-1"}`}
        >
          <p className="text-sm text-[var(--dim)]">{t("页面加载失败。检查网络后重新加载。")}</p>
          <button
            type="button"
            className="btn-ink rounded-full px-4 py-2 text-sm font-medium"
            onClick={() => window.location.reload()}
          >
            {t("重新加载")}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function DeferredView({ children, overlay = false }: { children: ReactNode; overlay?: boolean }) {
  return (
    <ViewBoundary overlay={overlay}>
      <Suspense fallback={<ViewLoading overlay={overlay} />}>{children}</Suspense>
    </ViewBoundary>
  );
}
