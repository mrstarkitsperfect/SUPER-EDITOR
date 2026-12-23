/** Downloads a file, trying again when the connection hiccups. Null when it can't be had. */
export async function grab(url: string, timeout = 90_000): Promise<Buffer | null> {
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise((r) => setTimeout(r, 700 * i * i));
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (res.status === 404) return null;
      console.warn(`download: ${res.status} from ${new URL(url).host}, trying again`);
    } catch (e) { console.warn(`download: ${(e as Error).cause ?? (e as Error).message}, trying again`); }
  }
  return null;
}
