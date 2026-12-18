// Network-layer service: the only sanctioned caller of api/client.ts from
// Application State actions (docs/client/Client.md: "Never calls SQLite or
// the backend directly; everything goes through services"). Components and
// store actions call this module — never api/client.ts or fetch() directly.
import { checkHealth, type HealthResponse } from "../api/client.js";

export async function fetchServerHealth(baseUrl?: string): Promise<HealthResponse> {
  return checkHealth(baseUrl);
}
