import type { MemberRole, Platform } from "@relayroom/shared";

export interface Env {
  DB: D1Database;
  ROOM_DO: DurableObjectNamespace;
  ATTACHMENTS: DurableObjectNamespace;
  EMAIL?: SendEmail;
  RELAYROOM_ADMIN_TOKEN?: string;
  CORS_ORIGIN?: string;
}

export interface AuthActor {
  id: string;
  roomId: string;
  name: string;
  role: MemberRole;
  platform: Platform;
  isAdmin: boolean;
}

export type AppVariables = {
  actor: AuthActor;
};
