/**
 * Run read-only SQL against local Docker Postgres or the hosted project.
 * Hosted uses the Management API (supabase login / SUPABASE_ACCESS_TOKEN).
 */
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const HOSTED_PROJECT_REF = 'essesdjgtmralbkglpzw';

export function wantsHosted(argv = process.argv) {
  return argv.includes('--hosted') || Boolean(process.env.SUPABASE_DB_URL);
}

function accessToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN.trim();
  const file = join(homedir(), '.supabase', 'access-token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  return '';
}

function localContainer() {
  const containers = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' })
    .split('\n')
    .filter((name) => name.startsWith('supabase_db_'));
  if (containers.length !== 1) {
    throw new Error(`Expected one local database container, found ${containers.join(', ') || 'none'}`);
  }
  return containers[0];
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean);
  if (lines.length === 0) return [];
  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row = {};
    headers.forEach((header, i) => {
      row[header] = cells[i] ?? '';
    });
    return row;
  });
}

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

function localRows(sql) {
  const headed = execFileSync(
    'docker',
    ['exec', '-i', localContainer(), 'psql', '-U', 'postgres', '-d', 'postgres', '--csv', '-c', sql],
    { encoding: 'utf8' },
  );
  return parseCsv(headed);
}

async function hostedRows(sql) {
  if (process.env.SUPABASE_DB_URL) {
    const headed = execFileSync('psql', [process.env.SUPABASE_DB_URL, '--csv', '-c', sql], { encoding: 'utf8' });
    return parseCsv(headed);
  }
  const token = accessToken();
  if (!token) {
    throw new Error('Hosted query needs SUPABASE_ACCESS_TOKEN or `supabase login` (~/.supabase/access-token).');
  }
  const ref = process.env.SUPABASE_PROJECT_REF || HOSTED_PROJECT_REF;
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: sql }),
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message || body.error || `Hosted SQL failed (${response.status})`);
  }
  if (Array.isArray(body)) return body;
  if (Array.isArray(body.data)) return body.data;
  throw new Error('Hosted SQL returned an unexpected shape');
}

export async function queryAdminSql(sql, { hosted = wantsHosted() } = {}) {
  return hosted ? hostedRows(sql) : localRows(sql);
}

export function truthy(value) {
  return value === true || value === 't' || value === 'true';
}
