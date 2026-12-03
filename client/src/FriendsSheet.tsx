import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { I, Sheet, SkeletonBareRows, copyText } from "./ui";

type Relationship = {
  requestId: number;
  publicId: string;
  direction: "sent" | "received";
  status: "pending" | "accepted";
};
type Directory = { myId: string; relationships: Relationship[] };

class FriendsError extends Error {
  constructor(public code: number, message: string) { super(message); }
}
async function friendsRequest<T>(path = "", body?: Record<string, string>): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/friends" + path, body === undefined ? { credentials: "same-origin" } : {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  } catch { throw new FriendsError(0, "网络连接不上，请重试。"); }
  const value = await res.json().catch(() => null);
  if (!value || typeof value !== "object") {
    throw new FriendsError(503, "服务器还没有接通真实好友功能。");
  }
  if (!res.ok) throw new FriendsError(res.status, typeof value.error === "string" ? value.error : "操作失败，请重试。");
  return value as T;
}
const key = ["verified-friends"] as const;
const inputStyle = "vt-well mt-1 min-h-11 w-full rounded-xl px-3 text-base text-[var(--text)]";
const submitStyle = "btn-gloss lg-press min-h-11 rounded-2xl px-5 py-2.5 font-semibold disabled:opacity-50";
const actionStyle = "yl-empty-action lg-press min-h-11 shrink-0 text-sm font-medium";

export function FriendsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const feed = useQuery({
    queryKey: key, queryFn: () => friendsRequest<Directory>(), enabled: open,
    retry: false, refetchInterval: (q) => q.state.status === "success" ? 10000 : false,
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [friendId, setFriendId] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; issue?: boolean } | null>(null);
  const failure = (e: Error) => setFeedback({text: e.message, issue: true});
  const refresh = () => qc.invalidateQueries({queryKey: key});
  const login = useMutation({
    mutationFn: (args: {email: string; password: string}) => friendsRequest<{myId: string}>("/session", args),
    onSuccess: async () => { setPassword(""); setFeedback(null); await refresh(); },
    onError: (e: Error) => { setPassword(""); failure(e); },
  });
  const logout = useMutation({
    mutationFn: () => friendsRequest("/logout", {}),
    onSuccess: async () => {
      await qc.cancelQueries({ queryKey: key });
      qc.removeQueries({ queryKey: key });
      setFeedback(null); setFriendId(""); setEmail(""); setPassword("");
      await refresh();
    },
    onError: failure,
  });
  const send = useMutation({
    mutationFn: (publicId: string) => friendsRequest("/requests", { publicId }),
    onSuccess: async () => { setFriendId(""); setFeedback({ text: "申请已发出，等对方同意后才会成为好友。" }); await refresh(); },
    onError: failure,
  });
  const decide = useMutation({
    mutationFn: ({ id, decision }: {id: number; decision: "accept" | "decline"}) =>
      friendsRequest("/requests/" + id, {decision}),
    onSuccess: async (_result, args) => { setFeedback({ text: args.decision === "accept" ? "好友关系已建立。" : "已拒绝申请。" }); await refresh(); },
    onError: failure,
  });
  const dismiss = () => { setPassword(""); setFeedback(null); onClose(); };
  const errorCode = feed.error instanceof FriendsError ? feed.error.code : 0;
  const rows = feed.data?.relationships ?? [];
  const hasData = errorCode === 401 || errorCode === 503 ? undefined : feed.data;
  const received = rows.filter(r => r.status === "pending" && r.direction === "received");
  const sent = rows.filter(r => r.status === "pending" && r.direction === "sent");
  const friends = rows.filter(r => r.status === "accepted");

  return (
    <Sheet open={open} onClose={dismiss} title="加好友">
      <div className="mx-auto flex w-full max-w-md flex-col gap-4 pb-5">
        {feed.isPending ? <SkeletonBareRows count={2} /> : null}
        {errorCode === 401 ? (
          <form className="flex flex-col gap-3" onSubmit={(e) => {
            e.preventDefault(); setFeedback(null); login.mutate({email: email.trim(), password});
          }}>
            <p className="text-sm text-[var(--dim)]">先用已注册的越聊邮箱验证身份。两边分别验证后，各自复制自己的好友号。</p>
            <label className="text-sm text-[var(--dim)]">邮箱
              <input autoComplete="username" type="email" value={email} onChange={e=>setEmail(e.target.value)} required className={inputStyle} />
            </label>
            <label className="text-sm text-[var(--dim)]">密码
              <input autoComplete="current-password" type="password" value={password} onChange={e=>setPassword(e.target.value)} required className={inputStyle} />
            </label>
            <button className={submitStyle} disabled={login.isPending} type="submit">{login.isPending ? "正在验证…" : "验证邮箱账号"}</button>
            <p className="text-xs text-[var(--dim)]">没有账号？可先到「设置」注册，再回到这里。</p>
          </form>
        ) : null}
        {feed.isError && errorCode !== 401 && !hasData ? (
          <div className="yl-status-note">
            <p role="status">{feed.error.message}</p>
            <button type="button" onClick={() => void feed.refetch()}>重新加载</button>
          </div>
        ) : null}

        {hasData ? (
          <>
            <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3">
              <p className="text-sm text-[var(--dim)]">我的好友号</p>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <strong className="text-lg text-[var(--text)] tabular-nums">{hasData.myId}</strong>
                <button type="button" className={actionStyle} onClick={async () => {
                  const ok = await copyText(hasData.myId);
                  setFeedback({text: ok ? "好友号已复制。" : "没能复制，请长按好友号复制。", issue: !ok});
                }}>{I.copy(16)} 复制好友号</button>
              </div>
              <button type="button" className={actionStyle + " mt-2"} onClick={async () => {
                const text = `在越聊打开「加好友」，用好友号 ${hasData.myId} 向我发申请。`;
                if (navigator.share) {
                  try { await navigator.share({ title: "加我为越聊好友", text }); return; }
                  catch (error) { if (error instanceof Error && error.name === "AbortError") return; }
                }
                const ok = await copyText(text);
                setFeedback({text: ok ? "邀请文案已复制。" : "没能分享，请手动复制好友号。", issue: !ok});
              }}>{I.share(16)} 分享好友号</button>
              <p className="mt-1 text-xs text-[var(--dim)]">好友号与当前邮箱账号绑定；旧版「关于／资料」里的本机编号不能用于申请。</p>
            </div>
            {feed.isError ? <p role="status" className="text-sm text-[var(--dim)]">暂时无法刷新，仍显示上次载入的记录。</p> : null}
            <form className="flex flex-col gap-2" onSubmit={(e) => {
              e.preventDefault();
              const id=friendId.trim().toUpperCase();
              if (!/^VT[1-9]\d{8}$/.test(id)) { setFeedback({text:"请输入 VT 加 9 位数字的好友号。", issue:true}); return; }
              setFeedback(null); send.mutate(id);
            }}>
              <label className="text-sm font-medium text-[var(--text)]">对方的好友号
                <input className={inputStyle} value={friendId} onChange={e=>setFriendId(e.target.value)} placeholder="VT123456789" maxLength={12} autoCapitalize="characters" autoCorrect="off" required />
              </label>
              <button className={submitStyle} disabled={send.isPending} type="submit">{send.isPending ? "发送中…" : "发送好友申请"}</button>
            </form>

            <section className="space-y-2" aria-label="收到的申请">
              <h3 className="text-base font-semibold text-[var(--text)]">收到的申请</h3>
              {!received.length ? <p className="text-sm text-[var(--dim)]">暂时没有待处理的申请。</p> : null}
              {received.map(row => (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface-2)] p-3" key={row.requestId}>
                  <span className="tabular-nums">{row.publicId}</span>
                  <div className="flex gap-2">
                    <button className={actionStyle} type="button" disabled={decide.isPending} onClick={() => decide.mutate({id: row.requestId, decision: "decline"})}>拒绝</button>
                    <button className={actionStyle} type="button" disabled={decide.isPending} onClick={() => decide.mutate({id: row.requestId, decision: "accept"})}>同意</button>
                  </div>
                </div>
              ))}
            </section>
            {sent.length ? (
              <section className="space-y-1" aria-label="已发送的申请">
                <h3 className="text-base font-semibold text-[var(--text)]">等待对方确认</h3>
                {sent.map(row => <p key={row.requestId} className="text-sm text-[var(--dim)] tabular-nums">{row.publicId}</p>)}
              </section>
            ) : null}
            <section className="space-y-1" aria-label="我的好友">
              <h3 className="text-base font-semibold text-[var(--text)]">我的好友</h3>
              {!friends.length ? <p className="text-sm text-[var(--dim)]">对方确认后，好友会出现在这里。</p> : null}
              {friends.map(row => <p key={row.requestId} className="rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm tabular-nums">{row.publicId}</p>)}
              <p className="text-xs text-[var(--dim)]">这里确认好友关系；跨账号聊天和呼叫不在此流程内。</p>
            </section>
            <div className="flex flex-wrap gap-2">
              <button className={actionStyle} type="button" onClick={() => void feed.refetch()} disabled={feed.isFetching}>刷新申请</button>
              <button className={actionStyle} type="button" onClick={() => logout.mutate()} disabled={logout.isPending}>退出好友账号</button>
            </div>
          </>
        ) : null}
        {feedback ? <p className={feedback.issue ? "text-sm text-[var(--red)]" : "text-sm text-[var(--text)]"} role={feedback.issue ? "alert" : "status"}>{feedback.text}</p> : null}
      </div>
    </Sheet>
  );
}
