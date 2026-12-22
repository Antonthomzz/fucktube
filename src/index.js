import { JSDOM } from "jsdom";

import { WebPoMinter } from "bgutils-js/webpo";
import { BotGuardClient, getChallenge } from "bgutils-js/botguard";
import { buildURL, getHeaders, USER_AGENT } from "bgutils-js/utils";

import { BinaryWriter } from "@bufbuild/protobuf/wire";

import { HTTP } from "./HTTP.js";

import {
    JsAnalyzer,
    JsExtractor,
    nsigMatcher,
    timestampMatcher
} from "./JavaScript.js";

const VIDEO_CODECS = ["av01", "vp9", "avc1"];

const REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";

const DEFAULT_TIMEZONE = Intl
    .DateTimeFormat()
    .resolvedOptions()
    .timeZone;

const CLIENT = {
    NAME: "VISIONOS",
    ID: "101",
    VERSION: "1.02",
    API_KEY: "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8",
    API_VERSION: "v1",
    USER_AGENT: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    DEVICE_MAKE: "Apple",
    DEVICE_MODEL: "RealityDevice17,1",
    OS_NAME: "visionOS",
    OS_VERSION: "26.5.23O471"
};

function random_string(length=11) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    return Array.from(
        { length },
        () => chars[Math.floor(Math.random() * chars.length)]
    ).join("");
}

function enc_visitor(id, timestamp) {
    const writer = new BinaryWriter();

    if (id !== "")
        writer
            .uint32(10)
            .string(id);

    if (timestamp !== 0)
        writer
            .uint32(40)
            .int32(timestamp);

    return encodeURIComponent(
        btoa(String.fromCharCode(...writer.finish()))
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
    );
}

class PoToken {
    constructor(minter) {
        this.minter = minter;
    }

    static async create() {
        const dom = new JSDOM("<!DOCTYPE html><html lang='en'><head></head><body></body></html>", {
            url: "https://www.youtube.com/",
            referrer: "https://www.youtube.com/",
            userAgent: USER_AGENT
        });

        Object.assign(globalThis, {
            window: dom.window,
            document: dom.window.document,
            location: dom.window.location,
            origin: dom.window.origin
        });

        if (!Reflect.has(globalThis, "navigator")) {
            Object.defineProperty(globalThis, "navigator", {
                value: dom.window.navigator
            });
        }

        const challenge = await getChallenge({
            fetchFunction: fetch,
            requestKey: REQUEST_KEY
        });

        const interpreter = challenge.interpreterJavascript?.privateDoNotAccessOrElseSafeScriptWrappedValue;

        if (!interpreter)
            throw new Error("BotGuard interpreter unavailable");

        new Function(interpreter)();

        const botGuard = await BotGuardClient.create({
            program: challenge.program,
            globalName: challenge.globalName,
            globalObject: globalThis
        });

        const webPoSignalOutput = [];

        const botGuardResponse = await botGuard.snapshot({
            webPoSignalOutput
        });

        const response = await fetch(buildURL("GenerateIT", true), {
            method: "POST",
            headers: getHeaders(),
            body: JSON.stringify([REQUEST_KEY, botGuardResponse])
        });

        if (!response.ok)
            throw new Error(`Failed to generate integrity token: ${response.status}`);

        const [integrityToken, estimatedTtlSecs, mintRefreshThreshold, websafeFallbackToken] = await response.json();

        if (!integrityToken)
            throw new Error("Invalid BotGuard integrity token");

        const minter = await WebPoMinter.create({
            integrityToken,
            estimatedTtlSecs,
            mintRefreshThreshold,
            websafeFallbackToken
        }, webPoSignalOutput);

        return new PoToken(minter);
    }

    async generate(videoId) {
        if (!videoId)
            throw new Error("Video ID is required");

        return this.minter.mintAsWebsafeString(videoId);
    }
}

class Player {
    constructor(player_id, signature_timestamp, data) {
        this.player_id = player_id;
        this.signature_timestamp = signature_timestamp;
        this.exportedVars = Player.#evaluate(data);
    }

    static async create() {
        const { body } = await HTTP.get("https://www.youtube.com/iframe_api");
        const match = /player\\?\/([a-zA-Z0-9_-]+)\\?\//.exec(body);

        const player_id = match?.[1] ?? null;

        if (!player_id)
            throw new Error("Failed to extract YouTube player ID.");

        const player = await HTTP.get(`https://www.youtube.com/s/player/${player_id}/player_es6.vflset/en_US/base.js`);

        if (player.statusCode !== 200)
            throw new Error(`Failed to fetch player JavaScript: ${player.statusCode}`);

        const analyzer = new JsAnalyzer(player.body, {
            extractions: [{
                friendlyName: "nsigFunction",
                match: nsigMatcher
            }, {
                friendlyName: "signatureTimestampVar",
                match: timestampMatcher,
                collectDependencies: false
            }]
        });

        const data = new JsExtractor(analyzer).buildScript({
            disallowSideEffectInitializers: true,
            exportRawValues: true,
            rawValueOnly: ["signatureTimestampVar"]
        });

        const signatureTimestamp = Number.parseInt(data.exportedRawValues?.signatureTimestampVar, 10) || 0;

        if (!data.exportedRawValues || !data.exportedRawValues?.signatureTimestampVar)
            console.warn("Failed to extract signature timestamp.");

        if (!data.exported.includes("nsigFunction"))
            console.warn("Failed to extract n/sig decipher function.");

        return new Player(player_id, signatureTimestamp, data);
    }

    static #evaluate(data) {
        const exportedVars = new Function(`${data.output}; return exportedVars;`)();

        if (!exportedVars || typeof exportedVars !== "object")
            throw new Error("Invalid exported player variables");

        return exportedVars;
    }

    static #process_nsig(exportedVars, n, sp, s) {
        const url = new URL("https://ytjs.googlevideo.com/videoplayback");

        url.searchParams.set("expire", "1234567890");

        if (n) {
            url.searchParams.set("n", n);
        }

        const nsigFunction = exportedVars.nsigFunction;

        if (typeof nsigFunction !== "function") {
            throw new Error("No n/sig decipher function extracted");
        }

        const result = nsigFunction(url.toString(), sp, s);
        const proto = Object.getPrototypeOf(result);

        for (const k of Object.getOwnPropertyNames(proto)) {
            if (k === "constructor" || k === "clone" || k === "set" || k === "get") continue;

            if (typeof result[k] === "function") {
                result[k]();
            }
        }

        const signature = result.get(sp);
        const decipheredN = result.get("n");

        return {
            sig: signature
                ? decodeURIComponent(signature)
                : undefined,
            n: decipheredN
                ? decodeURIComponent(decipheredN)
                : undefined
        };
    }

    async decipher(ses, videoId, input, signature_cipher, cipher) {
        input = input || signature_cipher || cipher;

        if (!input)
            throw new Error("No valid URL to decipher");

        const params = new URLSearchParams(input);
        const rawUrl = params.get("url") || input;

        let url;

        try { url = new URL(rawUrl); }
        catch { throw new Error("Invalid video URL"); }

        const n = url.searchParams.get("n") || "";
        const s = params.get("s") || "";
        const sp = params.get("sp") || "signature";

        if (n || s) {
            const result = Player.#process_nsig(this.exportedVars, n, s ? sp : "", s);

            if (s) {
                if (!result.sig) throw new Error("Got invalid signature from player");
                url.searchParams.set(sp, result.sig);
            }

            if (n) {
                if (!result.n || result.n === n) throw new Error("Failed to decipher nsig");
                url.searchParams.set("n", result.n);
            }
        }

        if (url.searchParams.get("sabr") !== "1") {
            const token = await ses.poToken.generate(videoId);
            url.searchParams.set("pot", token);
        }

        url.searchParams.set("cver", "1.02");

        return url.toString();
    }
}

export class Session {
    constructor() {
        this.logged_in = false;
        this.ready = this.#initialize();
    }

    async #initialize() {
        const [session, player, poToken] = await Promise.all([
            this.constructor.create_session(),
            Player.create(),
            PoToken.create()
        ]);

        Object.assign(this, session);

        this.player = player;
        this.poToken = poToken;

        const { context } = this;
        const { client } = context;

        const headers = {
            accept: "*/*",
            origin: "https://www.youtube.com",
            "accept-language": "*",
            "content-type": "application/json",
            "x-goog-visitor-id": client.visitorData,
            "x-youtube-client-version": client.clientVersion,
            "x-youtube-client-name": String(this.client_id ?? client.clientName),
            "user-agent": client.userAgent
        };

        this.headers = headers;

        return this;
    }

    static async create_session() {
        const js_data = await HTTP.get("https://www.youtube.com/sw.js_data", {
            responseType: "text",
            headers: {
                "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
        accept: "*/*",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
        referer: "https://www.youtube.com/sw.js",
        "accept-language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
        priority: "u=1, i",
        cookie: [
            "VISITOR_INFO1_LIVE=fMtaLe612bo",
            "VISITOR_PRIVACY_METADATA=CgJJRBIEGgAgRQ%3D%3D",
            "PREF=UTC",
            "GPS=1",
            "YSC=OYivdOxR2MA",
            "__Secure-ROLLOUT_TOKEN=COiomOjiyqTupgEQ-c272bCqmAMYlOzc56bnmAM%3D",
            "__Secure-YNID=CtsBCAUSjQEBrdpOCTJVlVKy-PQzlegTHjLWGASL3U8a-jVqYeYS3yuLkZ-Qy-gYuxs4Pt19afT5w8niUWKIiVT2m-nKtNIwQZflB9oT0xuUyiDNgSgtWLsXUSj859OmY97gs8uuqKaP2G2C6_YvHLQT4HIh6zzUdxZ8wz6FVCjYEobQVXe6Rx_U7z7tZxhD0opwuI4oBTJFAc8fMOrLYxdEE7bLOns9tP9sJQEAq8Q4Df2j-t9oxJ1ljo4SNrhIIkxjjUWLX5gp4QkrRdNB5SGbw7EHJOQgo0wArtQK"
        ].join("; ")
            }
        });

        console.log(js_data.body);

        if (js_data.statusCode !== 200)
            throw new Error(`Failed to initialize YouTube session: ${js_data.statusCode}`);

        if (!js_data.body.startsWith(")]}'"))
            throw new Error("Incorrect JSPB formatting.");

        const parsed = JSON.parse(js_data.body.slice(5));
        const [[device_info], api_key] = parsed[0][2];

        const visitor_data = device_info[13] || enc_visitor(random_string(), Math.floor(Date.now() / 1000));

        const session = {
            api_key: api_key || CLIENT.API_KEY,
            api_version: CLIENT.API_VERSION,
            account_index: 0,
            context: {
                client: {
                    hl: device_info[0],
                    gl: device_info[1],
                    remoteHost: device_info[3],
                    visitorData: visitor_data,
                    clientName: CLIENT.NAME,
                    clientVersion: CLIENT.VERSION,
                    userAgent: CLIENT.USER_AGENT,
                    deviceMake: CLIENT.DEVICE_MAKE,
                    deviceModel: CLIENT.DEVICE_MODEL,
                    osName: CLIENT.OS_NAME,
                    osVersion: CLIENT.OS_VERSION,
                    timeZone: device_info[79] || DEFAULT_TIMEZONE,
                    originalUrl: "https://www.youtube.com",
                    utcOffsetMinutes: -new Date().getTimezoneOffset(),
                    rolloutToken: device_info[107],
                    deviceExperimentId: device_info[103]
                },
                user: {
                    lockedSafetyMode: false,
                    enableSafetyMode: false
                },
                request: {
                    useSsl: true,
                    internalExperimentFlags: [],
                    consistencyTokenJars: []
                }
            }
        };

        const { body: config } = await HTTP.post("https://www.youtube.com/youtubei/v1/config", {
            searchParams: {
                key: session.api_key,
                prettyPrint: "false"
            },
            headers: {
                "accept": "*/*",
                "origin": "https://www.youtube.com",
                "referer": "https://www.youtube.com/",
                "accept-language": "id",
                "user-agent": CLIENT.USER_AGENT,
                "x-goog-visitor-id": visitor_data,
                "x-origin": "https://www.youtube.com",
                "x-youtube-client-version": CLIENT.VERSION
            },
            json: { context: session.context }
        });

        const global = config.responseContext?.globalConfigGroup;
        console.log(global)

        session.context.client.configInfo = {
            ...session.context.client.configInfo,
            coldConfigData: global?.rawColdConfigGroup?.configData,
            coldHashData: global?.coldHashData,
            hotHashData: global?.hotHashData
        };

        return session;
    }

    async execute(videoId) {
        await this.ready;

        const { context, player, headers } = this;

        const json = {
            context,
            videoId,
            racyCheckOk: false,
            contentCheckOk: false,
            playbackContext: {
                contentPlaybackContext: {
                    vis: 0,
                    splay: false,
                    lactMilliseconds: "-1",
                    signatureTimestamp: player.signature_timestamp
                }
            }
        };

        const poToken = await this.poToken.generate(videoId);
        if (this.poToken)
            json.serviceIntegrityDimensions = { poToken };
        console.log(json)

        return HTTP.post("https://www.youtube.com/youtubei/v1/player", {
            searchParams: { prettyPrint: "false" },
            headers,
            json
        }).then(r => {
            if (r.statusCode < 200 || r.statusCode >= 300)
                throw new Error(`Request failed with status code ${r.statusCode}: ${JSON.stringify(r.body)}`);

            return {
                success: true,
                status_code: r.statusCode,
                data: r.body
            };
        });
    }

    async get_po_token(videoId) {
        await this.ready;
        return this.poToken.generate(videoId);
    }
}

const session = new Session();

async function getVideo(videoId) {
    await session.ready;

    const response = await session.execute(videoId);
    const player = response?.data?.data || response?.data || response;

    if (!player || typeof player !== "object")
        throw new Error(`[YT] Invalid player response: ${videoId}`);

    const status = player.playabilityStatus || {};
    const streamingData = player.streamingData || {};

    const adaptiveFormats = Array.isArray(streamingData.adaptiveFormats)
        ? streamingData.adaptiveFormats
        : [];

    const regularFormats = Array.isArray(streamingData.formats)
        ? streamingData.formats
        : [];

    const formats = adaptiveFormats.length
        ? adaptiveFormats
        : regularFormats;

    if (status.status && status.status !== "OK") {
        console.error("[YT] Playback rejected:", {
            status: status.status,
            reason: status.reason,
            messages: status.messages
        });
    }

    if (!formats.length) {
        console.error("[YT] No formats available:", {
            videoId,
            responseKeys: Object.keys(response || {}),
            playerKeys: Object.keys(player),
            playabilityStatus: status,
            streamingDataKeys: Object.keys(streamingData)
        });

        throw new Error(`[YT] YouTube returned no formats: ${videoId} (${status.status || "UNKNOWN"})`);
    }

    const details = player.videoDetails || {};

    const videoCandidates = formats.filter(format =>
        format.url &&
        format.mimeType?.startsWith("video/") &&
        Number(format.height) > 0
    );

    const bestVideos = new Map();

    for (const format of videoCandidates) {
        const quality = format.qualityLabel || `${format.height}p`;
        const current = bestVideos.get(quality);

        if (!current) {
            bestVideos.set(quality, format);
            continue;
        }

        const formatMp4 = format.mimeType.toLowerCase().startsWith("video/mp4");
        const currentMp4 = current.mimeType.toLowerCase().startsWith("video/mp4");

        if (formatMp4 !== currentMp4) {
            if (formatMp4) bestVideos.set(quality, format);
            continue;
        }

        const codecA = VIDEO_CODECS.findIndex(codec => format.mimeType.toLowerCase().includes(codec));
        const codecB = VIDEO_CODECS.findIndex(codec => current.mimeType.toLowerCase().includes(codec));

        const priorityA = codecA < 0 ? VIDEO_CODECS.length : codecA;
        const priorityB = codecB < 0 ? VIDEO_CODECS.length : codecB;

        const bitrateA = Number(format.averageBitrate || format.bitrate || 0);
        const bitrateB = Number(current.averageBitrate || current.bitrate || 0);

        if (priorityA < priorityB || (priorityA === priorityB && bitrateA > bitrateB) || (priorityA === priorityB && bitrateA === bitrateB && (format.fps || 0) > (current.fps || 0))) {
            bestVideos.set(quality, format);
        }
    }

    const videos = [...bestVideos.values()].sort((a, b) => {
        if (b.height !== a.height) return b.height - a.height;
        return (b.fps || 0) - (a.fps || 0);
    });

    const audios = formats.filter(format => {
        if (!format.url || !format.mimeType?.startsWith("audio/"))
            return false;

        const track = format.audioTrack || {};

        const language = [
            format.languageCode,
            track.languageCode,
            track.id
        ].find(value => typeof value === "string" && value.length) || "";

        const trackName = [
            track.displayName,
            track.id,
            format.audioTrackName
        ].filter(Boolean).join(" ").toLowerCase();

        const isEnglish =
            /^en(?:[-_]|$)/i.test(language) ||
            /\benglish\b|\binggris\b/i.test(trackName);

        const isDubbed =
            track.audioIsDefault === false ||
            /\b(dub|dubbed|translated|translation|terjemahan)\b/i.test(trackName);

        return !isEnglish && !isDubbed;
    });

    audios.sort((a, b) => {
        const languageA = [
            a.languageCode,
            a.audioTrack?.languageCode,
            a.audioTrack?.id
        ].find(value => typeof value === "string") || "";

        const languageB = [
            b.languageCode,
            b.audioTrack?.languageCode,
            b.audioTrack?.id
        ].find(value => typeof value === "string") || "";

        const preferredA = /(?:^|[-_.])id(?:$|[-_.])/i.test(languageA);
        const preferredB = /(?:^|[-_.])id(?:$|[-_.])/i.test(languageB);

        if (preferredA !== preferredB)
            return Number(preferredB) - Number(preferredA);

        return Number(b.averageBitrate || b.bitrate || 0) -
               Number(a.averageBitrate || a.bitrate || 0);
    });

    const videoFormats = await Promise.all(
        videos.map(async format => ({
            url: await session.player.decipher(session, videoId, format.url),
            quality: format.qualityLabel || `${format.height}p`
        }))
    );

    const videoUrl = videoFormats[0]?.url || null;

    const audioUrl = audios[0]
        ? await session.player.decipher(session, videoId, audios[0].url)
        : null;

    return {
        id: details.videoId || videoId,
        title: details.title || null,
        description: details.shortDescription || null,
        author: details.author || null,
        channelId: details.channelId || null,
        duration: Number(details.lengthSeconds) || 0,
        viewCount: Number(details.viewCount) || 0,
        keywords: details.keywords || [],
        thumbnail: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
        isLive: Boolean(details.isLiveContent),
        quality: videos[0] ? videos[0].height >= 720 ? "HD" : "SD" : null,
        qualityLabel: videos[0]?.qualityLabel || null,
        width: videos[0]?.width || 0,
        height: videos[0]?.height || 0,
        video_url: videoUrl,
        audio_url: audioUrl,
        formats: videoFormats
    };
}

export { getVideo, session };
