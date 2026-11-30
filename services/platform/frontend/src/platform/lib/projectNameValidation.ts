import policy from "../../../../shared/catalogNamePolicy.json";

const invalidCharacters = new RegExp(policy.invalidCharacters, "u");

export function catalogNameError(value: string, label: string) {
  const name = value.trim();
  if (!name) return `${label} is required.`;
  if ([...name].length > policy.maximumLength) return `${label} must be ${policy.maximumLength} characters or fewer.`;
  if (invalidCharacters.test(name)) return `${label} cannot contain line breaks or other control characters.`;
  return "";
}

export function projectCreateNameErrors(projectName: string, applications: { id: string; name: string }[]) {
  const errors: Record<string, string> = {};
  const projectError = catalogNameError(projectName, "Project name");
  if (projectError) errors.project = projectError;
  const names = new Set<string>();
  for (const application of applications) {
    const error = catalogNameError(application.name, "Application name");
    const key = application.name.trim().toLowerCase();
    if (error) errors[application.id] = error;
    else if (names.has(key)) errors[application.id] = "Each application in this project needs a distinct name.";
    names.add(key);
  }
  return errors;
}
