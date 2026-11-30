import { excludeSensitiveStepParameterValues, mapStepParameterSegments } from "@hellotest/platform/frontend/src/shared/lib/stepParameters";

export function StepParameterizedText({
  text,
  values,
  sensitiveNames = [],
  availableProtectedNames = [],
  fallback = "—",
  className = ""
}: {
  text?: string | null;
  values?: Record<string, string>;
  sensitiveNames?: string[];
  availableProtectedNames?: string[];
  fallback?: string;
  className?: string;
}) {
  const segments = mapStepParameterSegments(text, excludeSensitiveStepParameterValues(values, sensitiveNames));

  if (!segments.length) {
    return <span className={className}>{fallback}</span>;
  }

  return (
    <span className={className}>
      {segments.map((segment, index) => {
        if (segment.type === "text") {
          return <span className="step-parameter-text-segment" key={`text-${index}`}>{segment.value}</span>;
        }

        const protectedValue = availableProtectedNames.includes(segment.name);
        return (
          <span
            className={segment.resolvedValue !== null || protectedValue ? "step-parameter-token is-resolved" : "step-parameter-token is-unresolved"}
            key={`${segment.name}-${index}`}
            title={protectedValue ? `${segment.token} is supplied and hidden` : segment.resolvedValue !== null ? `${segment.token} → ${segment.resolvedValue || "Empty value"}` : `${segment.token} is unresolved`}
          >
            {protectedValue ? `${segment.token} (hidden)` : segment.resolvedValue !== null ? segment.resolvedValue || "Empty value" : segment.token}
          </span>
        );
      })}
    </span>
  );
}
