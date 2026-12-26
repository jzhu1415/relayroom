export function mail(config, request = fetch) {
  if (config.WAKE_MODE !== "verified-free") return;
  const { CF_ACCOUNT_ID, CF_EMAIL_TOKEN, WAKE_VERIFIED } = config;
  if (!CF_ACCOUNT_ID || !CF_EMAIL_TOKEN || !WAKE_VERIFIED)
    throw Error("Missing email configuration");
  const allow = new Set(WAKE_VERIFIED.split(",").map((s) => s.trim()));
  return {
    async send({ from, to, subject, text }) {
      if (!allow.has(to)) throw Error("Recipient not verified");
      const res = await request(
        "https://api.cloudflare.com/client/v4/accounts/" +
          encodeURIComponent(CF_ACCOUNT_ID) +
          "/email/sending/send",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + CF_EMAIL_TOKEN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ from: from.email, to: [to], subject, text }),
          signal: AbortSignal.timeout(15000),
          redirect: "error",
        },
      );
      const data = await res.json();
      if (
        !res.ok ||
        !data.success ||
        ![
          ...(data.result?.delivered ?? []),
          ...(data.result?.queued ?? []),
        ].includes(to)
      )
        throw Error(
          "Email REST failure " +
            res.status +
            " " +
            Number(data.errors?.[0]?.code ?? 0),
        );
    },
  };
}
