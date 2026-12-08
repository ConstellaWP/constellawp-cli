/**
 * Resources of the ConstellaWP API v1, written by hand from the public
 * documentation. Fields marked "not served yet" are announced for later API
 * releases: they are optional so that today's responses still type-check.
 */

export type Role = 'owner' | 'admin' | 'member';

export interface MeUser {
  id: string;
  name: string;
  email: string;
  role: Role | string;
}

export interface MeOrganization {
  id: string;
  name: string;
  /** Not served yet. */
  region?: string;
  /** Not served yet. */
  plan?: string;
}

export interface MeToken {
  name: string;
  expires_at: string | null;
  restrictions: unknown;
}

export interface Me {
  user: MeUser;
  organization: MeOrganization;
  abilities: string[];
  /** Not served yet. */
  token?: MeToken;
}

export interface SiteClient {
  id: string;
  name: string;
}

export interface SiteTag {
  id: string;
  name: string;
  color: string | null;
}

export interface PendingUpdates {
  core: number;
  plugins: number;
  themes: number;
  translations: number;
  total: number;
}

export interface Site {
  id: string;
  name: string;
  url: string;
  status: 'active' | 'offline' | 'disconnected' | 'revoked' | string;
  wp_version: string | null;
  php_version: string | null;
  site_icon_url: string | null;
  is_multisite: boolean;
  environment: 'production' | 'staging' | 'development' | 'local' | string | null;
  main_site_id: string | null;
  backups_count: number;
  last_backup_at: string | null;
  client: SiteClient | null;
  tags: SiteTag[];
  /** Not served yet. */
  connection_state?: string;
  /** Not served yet. */
  last_seen_at?: string | null;
  /** Not served yet. */
  agent_version?: string | null;
  /** Not served yet. */
  pending_updates?: PendingUpdates;
  /** Not served yet. */
  open_vulnerabilities?: number;
  /** Not served yet. */
  dashboard_url?: string;
}

export interface BackupDestination {
  id: string;
  name: string;
  provider: string;
}

export interface BackupManifest {
  format: number;
  min_agent_version: string | null;
  scope: string | null;
  wp_version: string | null;
  php_version: string | null;
  plugin_version: string | null;
  safety: boolean;
}

export interface Backup {
  id: string;
  created_at: string;
  size_bytes: number | null;
  scope: 'full' | 'database-only' | 'differential' | string;
  parent_backup_id: string | null;
  expires_at: string | null;
  origin: 'manual' | 'policy' | 'pre_update' | string;
  destination: BackupDestination | null;
  destinations: BackupDestination[];
  manifest: BackupManifest;
}

export interface DownloadUrl {
  url: string;
  expires_at: string;
  size_bytes: number | null;
}

export interface Paginated<T> {
  data: T[];
  links?: { next?: string | null };
}

/** What an error body may say about the job it concerns (`site_busy`, for example). */
export interface JobReference {
  id: string;
  [key: string]: unknown;
}
