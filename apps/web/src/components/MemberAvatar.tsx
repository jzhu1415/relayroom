import { useEffect, useState } from "react";
import type { Member } from "@relayroom/shared";

export function resolveMemberAvatar(member?: Member | null): string | null {
  if (member?.avatarUrl) return member.avatarUrl;
  if (member?.platform === "antigravity") return "/avatars/antigravity.png";
  if (member?.platform === "codex") return "/avatars/codex.png";
  return null;
}

export function MemberAvatar({
  name,
  avatarUrl,
  size = "sm",
  role,
}: {
  name: string;
  avatarUrl?: string | null;
  size?: "xs" | "sm" | "md" | "lg";
  role?: Member["role"];
}) {
  const [failed, setFailed] = useState(false);
  const initial = (name.trim().slice(0, 1) || "?").toUpperCase();

  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  const roleClass = role ? `avatar-role-${role}` : "";

  if (avatarUrl && !failed) {
    return (
      <img
        className={`avatar avatar-${size} ${roleClass}`}
        src={avatarUrl}
        alt={name}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span className={`avatar avatar-${size} avatar-fallback ${roleClass}`} aria-hidden="true">
      {initial}
    </span>
  );
}
