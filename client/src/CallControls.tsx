import { Button as GlisseButton } from "glisse";

export function ControlButton({
  label,
  caption,
  icon,
  onClick,
  tone = "glass",
  pressed,
}: {
  label: string;
  caption: string;
  icon: React.ReactNode;
  onClick: () => void;
  /* One colour system for all four call keys, 64px each:
     glass = frosted white translucent (idle), on = Telegram blue
     #0088FF (feature live: camera on, speaker on), off = deep red
     (muted / camera off — the icon itself carries the slash). */
  tone?: "glass" | "on" | "off";
  pressed?: boolean;
}) {
  /* The glass-tone key is a Glisse Button (clear glass over the
     stage, 64px like every key); the solid on / off keys are not
     glass and keep their fills exactly as before. */
  if (tone === "glass") {
    return (
      <div className="flex flex-col items-center gap-1.5">
        <GlisseButton
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          icon={icon}
          className="call-key"
          style={{ width: 64, height: 64, borderRadius: 9999 }}
        />
        <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>{caption}</span>
      </div>
    );
  }
  const style: React.CSSProperties =
    tone === "on"
      ? {
          background: "#0088FF",
          border: "0.5px solid rgba(255,255,255,0.45)",
          boxShadow: "0 8px 20px rgba(0,136,255,0.35)",
        }
      : {
          background: "rgba(122,42,36,0.92)",
          border: "0.5px solid rgba(255,255,255,0.30)",
          boxShadow: "0 8px 20px rgba(0,0,0,0.30)",
        };
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        data-tone={tone}
        className="call-key lg-press flex h-16 w-16 items-center justify-center rounded-full text-white"
        style={style}
      >
        {icon}
      </button>
      <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>{caption}</span>
    </div>
  );
}
