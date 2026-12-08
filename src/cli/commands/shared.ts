import { ApiError, type ApiClient } from '../../api/client.js';
import type { Context, Credentials } from '../context.js';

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
  call<T>(work: (client: ApiClient) => Promise<T>): Promise<T>;
}

export function openSession(context: Context, profile: string): Session {
  const credentials = context.credentials(profile);
  const client = context.client(credentials);

  return {
    credentials,
    client,
    async call(work) {
      try {
        return await work(client);
      } catch (error) {
        if (error instanceof ApiError) {
          throw context.describeApiError(error, credentials, client.origin);
        }

        throw error;
      }
    },
  };
}
