/**
 * Resources of the ConstellaWP API v1, written by hand from its contract:
 * https://docs.constellawp.com/api/openapi-v1.yaml (ConstellaWP 0.30.0).
 * The API only grows by addition within v1, so unknown fields are ignored.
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
  region: string | null;
  plan: 'free' | 'solo' | 'team' | string;
}

export interface MeToken {
  name: string;
  preset: string | null;
  expires_at: string | null;
  restrictions: Record<string, unknown> | null;
}

export interface Me {
  user: MeUser;
  organization: MeOrganization;
  abilities: string[];
  /** Absent when the request did not come with an API token. */
  token?: MeToken;
}

export interface Overview {
  sites: {
    total: number;
    online: number;
    offline: number;
    disconnected: number;
    unreachable: number;
    revoked: number;
  };
  pending_updates: { sites: number; total: number };
  /** Sites whose ConstellaWP agent has an update. */
  agent_updates: number;
  /** Open findings by severity; null when vulnerabilities are not shown to the token's owner. */
  vulnerabilities: Record<VulnerabilityCount, number> | null;
  jobs: { running: number; failed_last_24h: number };
  /** Sites offline or disconnected, jobs failed in 24 hours, critical and high findings. */
  attention: number;
  generated_at: string;
}

export type VulnerabilityCount = 'critical' | 'high' | 'medium' | 'low' | 'none' | 'unrated';

export interface Reference {
  id: string;
  name: string;
}

export interface SiteReference extends Reference {
  url: string;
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

export type ConnectionState = 'online' | 'offline' | 'unreachable' | 'disconnected' | 'revoked';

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
  /** Any backup, full or not. */
  last_backup_at: string | null;
  client: Reference | null;
  tags: SiteTag[];
  connection_state: ConnectionState | string;
  last_seen_at: string | null;
  agent_version: string | null;
  agent_update_available: boolean;
  pending_updates: PendingUpdates;
  /** Null when vulnerabilities are not shown to the token's owner. */
  open_vulnerabilities: number | null;
  /** The last full backup that can be restored. */
  last_full_backup_at: string | null;
  /** Beyond what the plan covers: nothing new runs on it. */
  read_only: boolean;
  /** An update, a backup or a restore holds the site. */
  busy: boolean;
  dashboard_url: string;
  admin_url: string | null;
}

export interface PendingItem {
  slug: string;
  /** Plugins only. */
  file: string | null;
  name: string | null;
  installed: string | null;
  available: string | null;
  active: boolean;
  package_available: boolean;
  /** Why it cannot be installed now, as a sentence ("Requires PHP 8.2"). */
  blocked_by: string | null;
  blocked_after_core_update: string | null;
}

export interface SiteUpdates {
  core: { installed: string | null; available: string | null; managed_by_host: boolean } | null;
  plugins: PendingItem[];
  themes: PendingItem[];
  translations: number;
  total: number;
  last_inventory_at: string | null;
  /** Null when updates can be started; otherwise why not. */
  updates_unavailable: string | null;
  last_full_backup_at: string | null;
  /** Whether a backup can be taken first: the organization has somewhere to put it. */
  backup_possible: boolean;
}

/** A row of `GET /updates`: a site with updates waiting. */
export interface FleetUpdateRow {
  site: SiteReference;
  pending_updates: number;
  busy: boolean;
}

/** A row of `GET /updates?plugin=` or `?theme=`: a site where that extension is installed. */
export interface ExtensionRow {
  site: SiteReference;
  name: string | null;
  installed: string | null;
  available: string | null;
  has_update: boolean;
  active: boolean;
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
  scope: 'full' | 'database-only' | 'differential' | string | null;
  parent_backup_id: string | null;
  expires_at: string | null;
  origin: 'manual' | 'policy' | 'pre_update' | string | null;
  destination: BackupDestination | null;
  destinations: BackupDestination[];
  manifest: BackupManifest;
}

export interface DownloadUrl {
  /** A presigned link to the archive. Treat it as a secret. */
  url: string;
  expires_at: string;
  size_bytes: number | null;
}

export type JobStatus = 'queued' | 'running' | 'success' | 'warning' | 'failed';

export type JobType =
  | 'backup'
  | 'restore'
  | 'server_restore'
  | 'update_all'
  | 'update_core'
  | 'update_plugins'
  | 'update_themes'
  | 'inventory'
  | 'performance_scan';

export interface JobOrigin {
  via: 'dashboard' | 'api' | 'mcp' | 'schedule' | 'system' | string;
  token_id?: number;
  token_name?: string;
  client?: string;
}

export interface Job {
  id: string;
  site_id: string;
  site_name: string | null;
  type: JobType | string;
  type_label: string;
  /** The ConstellaWP agent's own update (an `update_plugins` job). */
  agent_update: boolean;
  status: JobStatus | string;
  progress: number | null;
  progress_message: string | null;
  current_item: { key: string; name: string; state: string } | null;
  waiting_for_backup: boolean;
  updated_count: number | null;
  failed_count: number | null;
  blocked_count: number | null;
  error: string | null;
  /** Why each item failed or was blocked, by item. */
  reasons: Record<string, string> | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** How long it ran, as words ("3 min 12 s"). */
  duration: string | null;
  dashboard_url: string;
  origin: JobOrigin | null;
  /** When to ask again; null once the job is over. */
  poll_after_seconds: number | null;
}

/** What an action answers with (202): the job to follow. */
export interface JobAccepted {
  job: Job;
}

/** What `POST /sites/{site}/updates` answers with: the update, and the backup it waits for. */
export interface UpdatesAccepted {
  job: Job;
  backup_job: Job | null;
}

export interface UpdateRequest {
  all?: boolean;
  core?: boolean;
  translations?: boolean;
  plugins?: { slug: string; file?: string }[];
  themes?: { slug: string }[];
  /** Required: true or false. The API refuses a request that says neither. */
  backup_first: boolean;
}

/** A notice the vulnerability source's licence asks every display to show. */
export interface VulnerabilityNotice {
  holder: 'defiant' | 'mitre' | 'other' | string;
  notice: string;
  license: string | null;
  license_url: string | null;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'none';

export interface Vulnerability {
  id: string;
  site: Reference;
  component: {
    type: 'plugin' | 'theme' | 'core' | string;
    slug: string | null;
    name: string | null;
    installed_version: string | null;
  };
  title: string | null;
  severity: Severity | string | null;
  score: number | null;
  cve: string | null;
  record_url: string | null;
  notices: (VulnerabilityNotice | string)[];
  status: 'open' | 'resolved' | string;
  opened_at: string | null;
  resolved_at: string | null;
}

export interface Paginated<T> {
  data: T[];
  links?: { next?: string | null };
}

/** What an error body may say about the job it concerns (`site_busy`, for example). */
export interface JobReference {
  id: string;
  type?: string;
  status?: string;
  [key: string]: unknown;
}
