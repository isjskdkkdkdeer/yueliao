import { useState } from "react";
import { AuthPanel } from "./email-auth";
import { PrivacyPage, TermsPage } from "./legal";
import { getUiLangPref, resolveUiLang, setCurrentUiLang, setUiLangPref, t, type UiLangPref } from "./i18n";
import { Segmented } from "./ui";
import "./signup-refresh.css";

export function WelcomePage({ notify }: { notify: (message: string, tone?: "ok" | "error") => void }) {
  const [view, setView] = useState<"terms" | "privacy" | null>(null);
  const [langPref, setLangPref] = useState<UiLangPref>(() => getUiLangPref() ?? "system");
  const changeLangPref = (value: UiLangPref) => {
    setLangPref(value);
    setUiLangPref(value);
    setCurrentUiLang(resolveUiLang(value));
  };
  return (
    <div className="yl-signup flex h-full flex-col">
      {/* The welcome view IS the whole screen: fixed height,
          flex column. The compact budget (top bar, 56px icon,
          one card, switch link, terms line, 16px bottom)
          totals ~530px, so at normal phone heights the content
          fits one screen exactly — scrollHeight equals the
          viewport height and nothing scrolls. The container
          still allows vertical scrolling for the two cases
          where the VISIBLE area shrinks below the content:
          the software keyboard opening over a small phone
          (the focused field and the 注册 button must stay
          reachable, never clipped), and the tallest combo
          (Vietnamese + mail-unconfigured banner) on a 667px
          screen. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-4">
        <div className="yl-signup-language pt-safe flex justify-end px-5 pt-3">
          <Segmented
            ariaLabel={t("选择语言")}
            className="yl-signup-language-control"
            vibrateOnChange={false}
            value={langPref}
            onChange={changeLangPref}
            options={[
              { value: "system", label: t("跟随系统") },
              { value: "zh", label: "中文", lang: "zh-CN" },
              { value: "vi", label: "Tiếng Việt", lang: "vi" },
            ]}
          />
        </div>
        <AuthPanel notify={notify} welcome onOpenTerms={(w) => setView(w)} />
      </div>
      {view === "terms" ? <TermsPage onBack={() => setView(null)} /> : null}
      {view === "privacy" ? (
        <PrivacyPage
          title={t("隐私政策")}
          backLabel={t("返回")}
          onBack={() => setView(null)}
        />
      ) : null}
    </div>
  );
}
