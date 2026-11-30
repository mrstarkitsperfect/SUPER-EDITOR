// Social scheduling for personal use: accounts, a post queue, and a scheduler loop.
import fs from "node:fs";
import type { ScheduledPost, SocialAccount } from "../../shared/types.ts";
import { db, fileFromUrl, save } from "./store.ts";

/** Which platforms can auto-post with the credentials in the environment. */
export function platformCapabilities() {
  return {
    youtube: !!(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET && process.env.YOUTUBE_REFRESH_TOKEN),
    tiktok: false, // needs an approved TikTok developer app (Content Posting API)
    instagram: false, // needs a Meta app + Instagram professional account (Graph API)
    x: false,
    facebook: false,
  } as Record<SocialAccount["platform"], boolean>;
}

const log = (p: ScheduledPost, msg: string) => p.log.push(`${new Date().toISOString()} ${msg}`);

async function youtubeAccessToken(): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.YOUTUBE_CLIENT_ID!,
      client_secret: process.env.YOUTUBE_CLIENT_SECRET!,
      refresh_token: process.env.YOUTUBE_REFRESH_TOKEN!,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`Google auth failed (${res.status})`);
  return ((await res.json()) as { access_token: string }).access_token;
}

async function postToYouTube(p: ScheduledPost): Promise<string> {
  if (!p.videoUrl) throw new Error("No video attached");
  const token = await youtubeAccessToken();
  const video = fs.readFileSync(fileFromUrl(p.videoUrl));
  const meta = {
    snippet: { title: p.title.slice(0, 100) || "Untitled", description: [p.caption, p.hashtags.map((h) => "#" + h.replace(/^#/, "")).join(" ")].filter(Boolean).join("\n\n"), tags: p.hashtags },
    status: { privacyStatus: process.env.YOUTUBE_PRIVACY ?? "private", selfDeclaredMadeForKids: false },
  };
  const boundary = "stylecut" + Date.now();
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: video/mp4\r\n\r\n`),
    video,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const res = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw new Error(`YouTube upload failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const j = (await res.json()) as { id: string };
  return `https://youtu.be/${j.id}`;
}

export async function publish(p: ScheduledPost) {
  const caps = platformCapabilities();
  let anyManual = false, anyFail = false;
  for (const aid of p.accountIds) {
    const acct = db.accounts.find((a) => a.id === aid);
    if (!acct) continue;
    if (acct.mode === "api" && caps[acct.platform]) {
      try {
        if (acct.platform === "youtube") log(p, `Posted to YouTube (${acct.handle}): ${await postToYouTube(p)}`);
      } catch (e) {
        anyFail = true;
        log(p, `Failed on ${acct.platform}: ${(e as Error).message}`);
      }
    } else {
      anyManual = true;
      log(p, `Ready to post on ${acct.platform} (${acct.handle}): download the video and paste the caption.`);
    }
  }
  p.status = anyFail ? "failed" : anyManual ? "ready" : "posted";
  save();
}

let timer: NodeJS.Timeout | null = null;
export function startScheduler() {
  if (timer) return;
  const tick = async () => {
    const now = Date.now();
    for (const p of db.posts) {
      if (p.status === "scheduled" && p.scheduledAt <= now) {
        log(p, "Scheduled time reached");
        await publish(p).catch((e) => { p.status = "failed"; log(p, (e as Error).message); });
      }
    }
  };
  timer = setInterval(() => void tick(), 30_000);
  void tick();
}
