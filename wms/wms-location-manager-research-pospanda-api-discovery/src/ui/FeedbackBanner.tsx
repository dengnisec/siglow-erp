interface FeedbackBannerProps {
  type: "error" | "notice" | "warning";
  message?: string | null | undefined;
  variant?: "default" | "pda";
  className?: string;
}

export function FeedbackBanner({
  type,
  message,
  variant = "default",
  className,
}: FeedbackBannerProps) {
  if (!message) return null;
  const role = type === "error" ? "alert" : "status";
  return (
    <div
      className={[
        "feedback-banner",
        `feedback-banner--${type}`,
        variant === "pda" ? "feedback-banner--pda" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      role={role}
    >
      {message}
    </div>
  );
}

interface FeedbackStackProps {
  error?: string | null;
  notice?: string | null;
  warning?: string | null;
  variant?: "default" | "pda";
  className?: string;
}

export function FeedbackStack({
  error,
  notice,
  warning,
  variant = "default",
  className,
}: FeedbackStackProps) {
  return (
    <div className={["feedback-stack", className ?? ""].filter(Boolean).join(" ") || undefined}>
      <FeedbackBanner type="error" message={error} variant={variant} />
      <FeedbackBanner type="warning" message={warning} variant={variant} />
      <FeedbackBanner type="notice" message={notice} variant={variant} />
    </div>
  );
}
