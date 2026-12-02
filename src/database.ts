import { Pool } from "pg";
import crypto from "crypto";
import type {
    ImageHashResult,
    UserColourRecord,
    VoteRecord,
    EmojiRecord,
} from "./types.js";

const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? "db",
    port: parseInt(process.env.POSTGRES_PORT ?? "5432"),
    user: process.env.POSTGRES_USER ?? "myuser",
    password: process.env.POSTGRES_PASSWORD ?? "mypassword",
    database: process.env.POSTGRES_DB ?? "mydb",
});

async function initDb(): Promise<void> {
    const schema = `
        CREATE TABLE IF NOT EXISTS timelapse (
            message_id TEXT NOT NULL,
            row_id INTEGER NOT NULL,
            key TEXT NOT NULL,
            is_delta BOOLEAN NOT NULL,
            user_id TEXT NOT NULL,
            timestamp BIGINT NOT NULL,
            readable_time TEXT NOT NULL,
            PRIMARY KEY (message_id, row_id)
        );

        CREATE INDEX IF NOT EXISTS idx_timelapse_message_id ON timelapse(message_id);

        CREATE TABLE IF NOT EXISTS colour (
            user_id TEXT PRIMARY KEY,
            hex_code INTEGER
        );

        CREATE TABLE IF NOT EXISTS vote (
            user_id TEXT PRIMARY KEY,
            timestamp BIGINT
        );

        CREATE TABLE IF NOT EXISTS image_hash (
            hash TEXT PRIMARY KEY,
            key TEXT
        );

        CREATE TABLE IF NOT EXISTS canvas_count (
            id INTEGER PRIMARY KEY CHECK (id = 0),
            count INTEGER NOT NULL
        );

        INSERT INTO canvas_count (id, count) VALUES (0, 0) ON CONFLICT DO NOTHING;

        CREATE TABLE IF NOT EXISTS canvas (
            message_id TEXT PRIMARY KEY,
            channel_id TEXT NOT NULL,
            guild_id TEXT,
            creator_id TEXT NOT NULL,
            created_at BIGINT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS canvas_guild_idx ON canvas (guild_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS canvas_creator_idx ON canvas (creator_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS emoji (
            hex TEXT PRIMARY KEY,
            emoji_string TEXT NOT NULL
        );
    `;
    await pool.query(schema);
}

export { initDb };

export async function closeDb(): Promise<void> {
    await pool.end();
}

export interface CanvasHistoryRow {
    row_id: number;
    key: string;
    is_delta: boolean;
    user_id: string;
    timestamp: number;
    readable_time: string;
}

export async function recordPixelUpdate(
    messageId: string,
    fkey: string,
    dkey: string | null | undefined,
    userId: string,
): Promise<void> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [messageId]);

        const ts = Math.floor(Date.now() / 1000);
        const readable = new Date(ts * 1000)
            .toISOString()
            .replace("T", " ")
            .substring(0, 19);

        const maxRowResult = await client.query<{ max_row_id: number | null }>(
            `SELECT MAX(row_id) AS max_row_id FROM timelapse WHERE message_id = $1`,
            [messageId],
        );
        const rowId = (maxRowResult.rows[0]?.max_row_id ?? -1) + 1;

        let keyToStore: string;
        let isDelta: boolean;

        // Store a full snapshot on row 0 (canvas creation), when there's no delta,
        // or every 10th row (rowId % 10 === 0) — no extra DB query needed.
        if (rowId === 0 || !dkey || rowId % 10 === 0) {
            keyToStore = fkey;
            isDelta = false;
        } else {
            keyToStore = dkey;
            isDelta = true;
        }

        await client.query(
            `INSERT INTO timelapse (message_id, row_id, key, is_delta, user_id, timestamp, readable_time)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [messageId, rowId, keyToStore, isDelta, userId, ts, readable],
        );

        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

function applyDeltaString(key: string, delta: string): string {
    for (const pixel of delta.split(",")) {
        const [numStr, colour] = pixel.split(":");
        const num = Number(numStr);
        key = key.slice(0, num * 6) + colour! + key.slice(num * 6 + 6);
    }
    return key;
}

/**
 * Atomically applies pixel deltas on top of the canvas's latest stored state
 * and returns the merged key. fallbackKey is used if history is empty.
 */
export async function applyPixelUpdate(
    messageId: string,
    deltas: string[],
    userId: string,
    fallbackKey: string,
): Promise<string> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [messageId]);

        const { rows } = await client.query<{
            row_id: number;
            key: string;
            is_delta: boolean;
        }>(
            `SELECT row_id, key, is_delta FROM timelapse
             WHERE message_id = $1
               AND row_id >= COALESCE(
                   (SELECT MAX(row_id) FROM timelapse
                    WHERE message_id = $1 AND NOT is_delta), 0)
             ORDER BY row_id`,
            [messageId],
        );

        let key = fallbackKey;
        for (const row of rows) {
            key = row.is_delta ? applyDeltaString(key, row.key) : row.key;
        }

        const delta = deltas.join(",");
        const newKey = applyDeltaString(key, delta);
        const rowId = rows.length ? rows[rows.length - 1]!.row_id + 1 : 0;
        const isFull = rowId === 0 || rowId % 10 === 0;

        const ts = Math.floor(Date.now() / 1000);
        const readable = new Date(ts * 1000)
            .toISOString()
            .replace("T", " ")
            .substring(0, 19);

        await client.query(
            `INSERT INTO timelapse (message_id, row_id, key, is_delta, user_id, timestamp, readable_time)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [messageId, rowId, isFull ? newKey : delta, !isFull, userId, ts, readable],
        );

        await client.query("COMMIT");
        return newKey;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

/** Records a canvas so the gallery can list it. Safe to call twice for the same message. */
export async function recordCanvas(
    messageId: string,
    channelId: string,
    guildId: string | null,
    creatorId: string,
): Promise<void> {
    const ts = Math.floor(Date.now() / 1000);
    await pool.query(
        `INSERT INTO canvas (message_id, channel_id, guild_id, creator_id, created_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (message_id) DO NOTHING`,
        [messageId, channelId, guildId, creatorId, ts],
    );
}

/** Removes a canvas from the gallery once its message is gone. */
export async function deleteCanvas(messageId: string): Promise<void> {
    await pool.query(`DELETE FROM canvas WHERE message_id = $1`, [messageId]);
}

/** Gallery scope: a guild's public canvases, or every canvas a user created. */
export type GalleryScope =
    | { kind: "guild"; guildId: string }
    | { kind: "user"; userId: string };

export interface GalleryRow {
    message_id: string;
    channel_id: string;
    guild_id: string | null;
    creator_id: string;
    created_at: string;
}

/**
 * Current full canvas key for a message. Rows are full snapshots or deltas,
 * so replay the deltas after the last full row, the same way applyPixelUpdate does.
 */
export async function getLatestCanvasKey(
    messageId: string,
): Promise<string | null> {
    const result = await pool.query<{
        row_id: number;
        key: string;
        is_delta: boolean;
    }>(
        `SELECT row_id, key, is_delta FROM timelapse
         WHERE message_id = $1
           AND row_id >= COALESCE(
               (SELECT MAX(row_id) FROM timelapse
                WHERE message_id = $1 AND is_delta = false), 0)
         ORDER BY row_id`,
        [messageId],
    );

    let key: string | null = null;
    for (const row of result.rows) {
        if (!row.is_delta) {
            key = row.key;
        } else if (key !== null) {
            key = applyDeltaString(key, row.key);
        } else {
            return null; // delta with no snapshot before it
        }
    }
    return key;
}

function scopeClause(
    scope: GalleryScope,
    alias = "",
): { where: string; param: string } {
    const prefix = alias ? `${alias}.` : "";
    return scope.kind === "guild"
        ? { where: `${prefix}guild_id = $1`, param: scope.guildId }
        : { where: `${prefix}creator_id = $1`, param: scope.userId };
}

export async function countGallery(scope: GalleryScope): Promise<number> {
    const { where, param } = scopeClause(scope);
    const result = await pool.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM canvas WHERE ${where}`,
        [param],
    );
    return parseInt(result.rows[0]!.count);
}

/** Newest-first page of canvases in the given scope. */
export async function listGallery(
    scope: GalleryScope,
    page: number,
    pageSize: number,
): Promise<GalleryRow[]> {
    const { where, param } = scopeClause(scope, "c");
    const result = await pool.query<GalleryRow>(
        `SELECT c.message_id, c.channel_id, c.guild_id, c.creator_id, c.created_at
         FROM canvas c
         WHERE ${where}
         ORDER BY c.created_at DESC, c.message_id DESC
         LIMIT $2 OFFSET $3`,
        [param, pageSize, page * pageSize],
    );
    return result.rows;
}

export async function getCanvasHistory(
    messageId: string,
): Promise<CanvasHistoryRow[]> {
    const result = await pool.query<CanvasHistoryRow>(
        `SELECT row_id, key, is_delta, user_id, timestamp, readable_time
         FROM timelapse
         WHERE message_id = $1
         ORDER BY row_id`,
        [messageId],
    );
    return result.rows;
}

/** Number of history rows — equals the frame count of the base timelapse. */
export async function getCanvasHistoryCount(messageId: string): Promise<number> {
    const result = await pool.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM timelapse WHERE message_id = $1`,
        [messageId],
    );
    return parseInt(result.rows[0]?.count ?? "0", 10);
}

export async function revertLastPixel(
    messageId: string,
): Promise<string | null> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [messageId]);

        const histResult = await client.query<CanvasHistoryRow>(
            `SELECT row_id, key, is_delta, user_id, timestamp, readable_time
             FROM timelapse WHERE message_id = $1 ORDER BY row_id`,
            [messageId],
        );
        const rows = histResult.rows;

        if (rows.length === 0) {
            await client.query("COMMIT");
            return null;
        }

        if (rows.length === 1) {
            await client.query("COMMIT");
            return rows[0]!.key;
        }

        await client.query(
            `DELETE FROM timelapse
             WHERE message_id = $1 AND row_id = (
                 SELECT MAX(row_id) FROM timelapse WHERE message_id = $1
             )`,
            [messageId],
        );

        rows.pop();

        await client.query("COMMIT");

        const snapshotIndex = rows.findLastIndex(
            (row) => row.is_delta === false,
        );
        if (snapshotIndex === -1) return null;

        let key = rows[snapshotIndex]!.key;
        for (let i = snapshotIndex + 1; i < rows.length; i++) {
            const delta = rows[i]?.key.split(",");
            for (const pixel of delta!) {
                const [numStr, colour] = pixel.split(":");
                const num = Number(numStr);
                key = key.slice(0, num * 6) + colour + key.slice(num * 6 + 6);
            }
        }

        return key;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

export async function getUserColour(userId: string): Promise<string> {
    const result = await pool.query<{ hex_code: number }>(
        `INSERT INTO colour (user_id, hex_code) VALUES ($1, 0)
         ON CONFLICT (user_id) DO NOTHING
         RETURNING hex_code`,
        [userId],
    );

    if (result.rows.length > 0) {
        return result.rows[0]!.hex_code.toString(16).padStart(6, "0");
    }

    const existing = await pool.query<{ hex_code: number }>(
        `SELECT hex_code FROM colour WHERE user_id = $1`,
        [userId],
    );
    return existing.rows[0]!.hex_code.toString(16).padStart(6, "0");
}

export async function setUserColour(
    userId: string,
    hexCode: string,
): Promise<void> {
    const intValue = parseInt(hexCode, 16);
    await pool.query(
        `INSERT INTO colour (user_id, hex_code) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET hex_code = EXCLUDED.hex_code`,
        [userId, intValue],
    );
}

export async function getCanvasCount(): Promise<number> {
    const result = await pool.query<{ count: number }>(
        `SELECT count FROM canvas_count WHERE id = 0`,
    );
    return result.rows[0]?.count ?? 0;
}

export async function incrementCanvasCount(): Promise<void> {
    await pool.query(
        `INSERT INTO canvas_count (id, count) VALUES (0, 1)
         ON CONFLICT (id) DO UPDATE SET count = canvas_count.count + 1`,
    );
}

export async function saveImageHash(
    key: string,
    size: number,
): Promise<string> {
    const combinedKey = `${size}-${key}`;
    const hash = crypto.createHash("sha256").update(combinedKey).digest("hex");

    await pool.query(
        `INSERT INTO image_hash (hash, key) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [hash, combinedKey],
    );

    return hash;
}

export async function getImageHash(hash: string): Promise<ImageHashResult> {
    const result = await pool.query<{ key: string }>(
        `SELECT key FROM image_hash WHERE hash = $1`,
        [hash],
    );

    const row = result.rows[0];
    if (!row?.key) return null;

    const firstHyphenIndex = row.key.indexOf("-");
    if (firstHyphenIndex === -1) return null;

    const sizeStr = row.key.substring(0, firstHyphenIndex);
    const keyStr = row.key.substring(firstHyphenIndex + 1);
    const size = parseInt(sizeStr, 10);

    return isNaN(size) ? null : [size, keyStr];
}

export async function hasUserVoted(userId: string): Promise<boolean> {
    const result = await pool.query<{ timestamp: number }>(
        `SELECT timestamp FROM vote WHERE user_id = $1`,
        [userId],
    );

    const row = result.rows[0];
    if (!row) return false;

    const currentTs = Math.floor(Date.now() / 1000);
    return currentTs - row.timestamp < 43200;
}

export async function recordVote(userId: string): Promise<void> {
    const timestamp = Math.floor(Date.now() / 1000);

    await pool.query(
        `INSERT INTO vote (user_id, timestamp)
         VALUES ($1, $2)
         ON CONFLICT (user_id)
         DO UPDATE SET timestamp = EXCLUDED.timestamp`,
        [userId, timestamp],
    );
}

// ---- Emoji Table ----

export async function syncEmojiTable(
    emojis: Array<{ name: string | null; toString(): string }>,
): Promise<void> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("DELETE FROM emoji");

        for (const emoji of emojis) {
            if (!emoji.name) continue;
            await client.query(
                `INSERT INTO emoji (hex, emoji_string) VALUES ($1, $2)
                 ON CONFLICT (hex) DO UPDATE SET emoji_string = EXCLUDED.emoji_string`,
                [emoji.name.toLowerCase(), emoji.toString()],
            );
        }

        await client.query("COMMIT");
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

export async function getEmojiByHex(hex: string): Promise<string | null> {
    const result = await pool.query<{ emoji_string: string }>(
        `SELECT emoji_string FROM emoji WHERE hex = $1`,
        [hex.toLowerCase()],
    );
    return result.rows[0]?.emoji_string ?? null;
}

export async function upsertEmojiRecord(
    hex: string,
    emojiString: string,
): Promise<void> {
    await pool.query(
        `INSERT INTO emoji (hex, emoji_string) VALUES ($1, $2)
         ON CONFLICT (hex) DO UPDATE SET emoji_string = EXCLUDED.emoji_string`,
        [hex.toLowerCase(), emojiString],
    );
}

export async function deleteEmojiRecord(hex: string): Promise<void> {
    await pool.query(`DELETE FROM emoji WHERE hex = $1`, [hex.toLowerCase()]);
}

export async function getEmojiCount(): Promise<number> {
    const result = await pool.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM emoji`,
    );
    return parseInt(result.rows[0]?.count ?? "0", 10);
}

export async function getOldestNonPresetEmoji(
    presetHexes: string[],
): Promise<{ hex: string; emoji_string: string } | null> {
    const result = await pool.query<{ hex: string; emoji_string: string }>(
        `SELECT hex, emoji_string FROM emoji
         WHERE hex <> ALL($1::text[])
         LIMIT 1`,
        [presetHexes],
    );
    return result.rows[0] ?? null;
}
