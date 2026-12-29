import { tgCall } from './telegram.js';

export async function setWebhook(env, url, secretToken, allowedUpdates) {
  return tgCall(env, 'setWebhook', { url, secret_token: secretToken, allowed_updates: allowedUpdates, max_connections: 40 });
}

export async function getWebhookInfo(env) {
  return tgCall(env, 'getWebhookInfo', {});
}
