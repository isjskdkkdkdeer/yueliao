import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { t } from "./i18n";
import { Sheet } from "./ui";

export const friendRequestsKey = ["friend-requests"] as const;

export function useFriendRequests(accountId: string) {
  return useQuery({
    queryKey: [...friendRequestsKey, accountId],
    enabled: Boolean(accountId),
    queryFn: ({ signal }) => api.listFriendRequests({}, { signal }),
    refetchInterval: 12_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  });
}

const actionButton = "min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50";

export function FriendRequestsSheet({ open, close, requests, notify }: {
  open: boolean;
  close: () => void;
  requests: ReturnType<typeof useFriendRequests>;
  notify: (message: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const reply = useMutation({
    mutationFn: ({ id, decision }: { id: number; decision: "accepted" | "declined" }) =>
      api.respondFriendRequest({ id, decision }),
    onSuccess: async ({ status }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: friendRequestsKey }),
        qc.invalidateQueries({ queryKey: ["contacts"] }),
      ]);
      notify(t(status === "accepted" ? "已同意好友申请" : "已拒绝好友申请"));
    },
    onError: () => notify(t("处理失败，请重试"), "error"),
  });

  return (
    <Sheet open={open} onClose={close} title={t("好友申请")}>
      <div className="space-y-4 pb-4">
        {requests.isPending ? <p role="status" className="text-sm text-[var(--dim)]">{t("正在加载好友申请…")}</p> : null}
        {requests.isError ? <div role="alert" className="flex items-center justify-between gap-2">
          <span className="text-sm">{t("好友申请加载失败")}</span>
          <button type="button" className={actionButton} onClick={() => void requests.refetch()}>{t("重试")}</button>
        </div> : null}
        {requests.data ? <>
          <section aria-label={t("收到的申请")}>
            <h3 className="mb-2 text-sm font-semibold text-[var(--dim)]">{t("收到的申请")}</h3>
            {requests.data.incoming.length === 0 ? (
              <p className="rounded-2xl bg-[var(--surface-2)] px-3 py-3 text-sm text-[var(--dim)]">{t("暂无待处理的好友申请")}</p>
            ) : (
              <ul className="space-y-2">
                {requests.data.incoming.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--surface-2)] p-3">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{item.name || item.yueliao_id}</p>
                      <p className="text-xs tabular-nums text-[var(--dim)]">{item.yueliao_id}</p>
                    </div>
                    <div className="flex gap-1">
                      <button type="button" className={actionButton} disabled={reply.isPending}
                        onClick={() => reply.mutate({ id: item.id, decision: "declined" })}>{t("拒绝")}</button>
                      <button type="button" className={actionButton + " bg-[var(--surface)] text-[var(--accent)]"} disabled={reply.isPending}
                        onClick={() => reply.mutate({ id: item.id, decision: "accepted" })}>{t("同意")}</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {requests.data.outgoing.length ? <section aria-label={t("我发出的申请")}>
            <h3 className="mb-2 text-sm font-semibold text-[var(--dim)]">{t("我发出的申请")}</h3>
            <ul className="divide-y divide-[var(--hairline)]">
              {requests.data.outgoing.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{item.name}</p>
                    <p className="text-xs tabular-nums text-[var(--dim)]">{item.yueliao_id}</p>
                  </div>
                  <span className="shrink-0 text-sm text-[var(--dim)]">{t(item.status === "pending" ? "等待同意" : item.status === "accepted" ? "已通过" : "未通过")}</span>
                </li>
              ))}
            </ul>
          </section> : null}
        </> : null}
      </div>
    </Sheet>
  );
}
