import 'dotenv/config';
import { resolve } from 'node:path';

export interface ModelConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

export function readModelConfig(environment: NodeJS.ProcessEnv = process.env): ModelConfig | null {
  const apiKey = environment.OPENAI_API_KEY?.trim();
  const model = environment.OPENAI_MODEL?.trim();
  if (!apiKey || !model) return null;
  const baseURL = (environment.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const parsed = new URL(baseURL);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('OPENAI_BASE_URL 必须是不含用户名或密码的 HTTP(S) 地址');
  }
  return { baseURL, apiKey, model };
}

export function workspaceRoot(): string {
  return resolve(process.env.LAZYNOTE_ROOT || process.cwd());
}
