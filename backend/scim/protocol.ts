const USER_NAME_FILTER =
  /^\s*userName\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

export function parseUserNameFilter(
  filter: string,
): { email: string } | null | "invalid" {
  const match = USER_NAME_FILTER.exec(filter);
  if (!match) {
    return "invalid";
  }

  try {
    const email = JSON.parse(`"${match[1]}"`);
    return typeof email === "string" && email.trim()
      ? { email: email.trim().toLowerCase() }
      : "invalid";
  } catch {
    return "invalid";
  }
}

export function displayNameFromNames(
  firstName: string | null,
  lastName: string | null,
  email: string,
): string {
  const name = [firstName, lastName]
    .map((part) => part?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
  return name || email;
}

export function workPhoneFromScim(value: unknown): string | null | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const phone = value.find(
    (item) =>
      item &&
      typeof item === "object" &&
      "type" in item &&
      typeof item.type === "string" &&
      item.type.toLowerCase() === "work",
  );
  if (!phone || typeof phone !== "object" || !("value" in phone)) {
    return phone ? undefined : null;
  }
  if (typeof phone.value !== "string") {
    return undefined;
  }
  return phone.value.trim() || null;
}
