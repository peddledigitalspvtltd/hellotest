import { useId, type ReactNode } from "react";

export function Panel({
  title,
  titleVariant = "heading",
  subtitle,
  showHeading = false,
  actions,
  className = "",
  children
}: {
  title: string;
  titleVariant?: "heading" | "eyebrow";
  subtitle?: string;
  showHeading?: boolean;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} aria-describedby={subtitle ? `${id}-description` : undefined} className={`panel card ${className}`.trim()}>
      <div className={showHeading ? "panel-title-block" : "visually-hidden"}>
        <h2 className={titleVariant === "eyebrow" ? "eyebrow" : undefined} id={id}>{title}</h2>
        {subtitle && <p id={`${id}-description`}>{subtitle}</p>}
      </div>
      {actions ? <div className="panel-actions-inline">{actions}</div> : null}
      {children}
    </section>
  );
}
