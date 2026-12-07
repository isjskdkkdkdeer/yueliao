import { useLayoutEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { I, morphTitleOrigin, reducedMotion, useSwipeBack } from "./ui";

export function Section({
  title,
  footnote,
  tight,
  plain,
  children,
}: {
  title?: string;
  footnote?: string;
  /** Tighter top gap — used by the settings home list only, so the
      whole list fits one screen; sub-pages keep the roomier rhythm. */
  tight?: boolean;
  /** No card, no title, no margins: the children render flat.
      Used when the section's content lives inside a sheet, whose
      own padding and title already frame it. */
  plain?: boolean;
  children: React.ReactNode;
}) {
  if (plain) return <>{children}</>;
  return (
    <section className={tight ? "mt-4" : "mt-7"}>
      {title ? (
        <h2 className="px-4 pb-2 text-sm font-semibold text-[var(--dim)]">{title}</h2>
      ) : null}
      <div className="vt-card mx-4 overflow-hidden rounded-[20px] bg-[var(--surface)]">{children}</div>
      {footnote ? (
        <p className="px-4 pt-2 text-sm leading-relaxed text-[var(--faint)]">{footnote}</p>
      ) : null}
    </section>
  );
}

/* Second-level page shell: slides in from the right over the settings
   menu, with the shared push header (back button + centred title). */
export function SubPage({
  title,
  backLabel,
  onBack,
  children,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  children: React.ReactNode;
}) {
  const swipe = useSwipeBack(onBack);
  // Scrolling condenses the header title into the top bar (pattern a,
  // second half): past a short scroll the centred title settles
  // smaller and dimmer while the bar stays put.
  const [scrolled, setScrolled] = useState(false);
  return (
    <div
      className="vt-push-in absolute inset-0 z-30 flex flex-col"
      style={{ background: "var(--yl-ambient, var(--ambient))" }}
      {...swipe}
    >
      <PushHeader title={title} backLabel={backLabel} onBack={onBack} condensed={scrolled} />
      <div
        className="min-h-0 flex-1 overflow-y-auto pb-12"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 36)}
      >
        {children}
      </div>
    </div>
  );
}

export function PushHeader({
  title,
  onBack,
  backLabel = t("返回设置"),
  condensed,
}: {
  title: string;
  onBack: () => void;
  backLabel?: string;
  condensed?: boolean;
}) {
  const titleRef = useRef<HTMLSpanElement>(null);
  // Title flight: if the tap that opened this page was recorded by
  // the settings Row, the header title starts at that row's exact
  // centre (slightly enlarged, like the row label it was) and flies
  // home on the expand curve; the parent page's name rides in as the
  // back label beside the chevron.
  useLayoutEffect(() => {
    const origin = morphTitleOrigin.current;
    morphTitleOrigin.current = null;
    const el = titleRef.current;
    if (!origin || !el || origin.label !== title || reducedMotion()) return;
    const r = el.getBoundingClientRect();
    const dy = origin.cy - (r.top + r.height / 2);
    if (Math.abs(dy) < 4) return;
    const anim = el.animate(
      [
        { transform: `translateY(${dy}px) scale(1.12)`, opacity: "0.35" },
        { transform: "translateY(0px) scale(1)", opacity: "1" },
      ],
      { duration: 540, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
    return () => anim.cancel();
    // Runs once on mount: the origin is the tap that opened the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const backText = backLabel.replace(/^返回/, "") || t("返回");
  return (
    <header className="pt-safe shrink-0">
      <div
        className="vt-navbar relative flex items-center gap-1 px-2 pb-2"
      >
        <button
          type="button"
          aria-label={backLabel}
          onClick={onBack}
          className="vt-hit relative z-10 flex h-10 items-center gap-0.5 rounded-full pr-2 pl-1 text-[var(--accent)] active:bg-[var(--surface-3)]"
        >
          {I.chevL(24)}
          <span className="vt-backlabel-in text-base">{backText}</span>
        </button>
        <h1 className="pointer-events-none absolute inset-0 flex items-center justify-center text-base font-semibold text-[var(--text)]">
          <span
            ref={titleRef}
            className="transition-[transform,opacity] duration-300"
            style={
              condensed
                ? { transform: "scale(0.9)", opacity: 0.75 }
                : undefined
            }
          >
            {title}
          </span>
        </h1>
        <span className="ml-auto w-10" />
      </div>
      <div className="vt-hairline" />
    </header>
  );
}
