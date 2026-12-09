import { randomUUID } from 'node:crypto';
import { ApiError, type ApiClient } from '../../api/client.js';
import type { Site } from '../../api/types.js';
import type { Context, Credentials, ErrorContext } from '../context.js';
import { findSite } from '../site-resolver.js';

/** Options every command understands. */
export interface GlobalOptions {
  profile: string;
}

export interface ReadOptions extends GlobalOptions {
  json?: boolean;
}

export interface Session {
  credentials: Credentials;
  client: ApiClient;
  /** Runs an API call and turns its errors into messages that say what to do. */
  call<T>(work: (client: ApiClient) => Promise<T>, about?: ErrorContext): Promise<T>;
  /** The site a command line names: its ID, its domain or part of its name. */
  site(query: string): Promise<Site>;
}

export function openSession(context: Context, profile: string): Session {
  const credentials = context.credentials(profile);
  const client = context.client(credentials);

  const session: Session = {
    credentials,
    client,
    async call(work, about) {
      try {
        return await work(client);
      } catch (error) {
        if (error instanceof ApiError) {
          throw context.describeApiError(error, credentials, client.origin, about);
        }

        throw error;
      }
    },
    async site(query) {
      const sites = await session.call((api) => api.listSites(), { ability: 'sites:read' });
      return findSite(sites, query, context.bin);
    },
  };

  return session;
}

/** A fresh `Idempotency-Key` for one action: the same key is reused only by the retries of that action. */
export function idempotencyKey(): string {
  return `cli-${randomUUID()}`;
}
