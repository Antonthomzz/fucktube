import { Pool } from "undici";
import { createHash } from "node:crypto";

import COOKIES from "../Cookies.json" with { type: "json" };

const pools = new Map();

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const POOL_OPTIONS = {
    connections: 16,
    pipelining: 1,
    keepAliveTimeout: 10_000,
    keepAliveMaxTimeout: 30_000,
    connectTimeout: 10_000
};

const AUTH_COOKIE_NAMES = new Set([
    "SAPISID",
    "APISID",
    "SID",
    "HSID",
    "SSID",
    "VISITOR_INFO1_LIVE",
    "__Secure-1PSID",
    "__Secure-3PSID",
    "__Secure-1PAPISID",
    "__Secure-3PAPISID"
]);

const authCookies = COOKIES.filter(cookie => AUTH_COOKIE_NAMES.has(cookie.name));
const origin = "https://www.youtube.com";
const timestamp = Math.floor(Date.now() / 1000);

function createHashHeader(name) {
    const value = COOKIES.find(c => c.name === name)?.value;

    if (!value)
        return null;

    const hash = createHash("sha1")
        .update(`${timestamp} ${value} ${origin}`)
        .digest("hex");

    return `${timestamp}_${hash}`;
}

const DEFAULT_HEADERS = {
    "x-goog-authuser": "0",
    "x-origin": "https://www.youtube.com",
    "x-youtube-bootstrap-logged-in": "true",
    cookie: authCookies
        .map(({ name, value }) => `${name}=${value}`)
        .join("; "),
    authorization: [["SAPISIDHASH", "SAPISID"], ["SAPISID1PHASH", "__Secure-1PAPISID"], ["SAPISID3PHASH", "__Secure-3PAPISID"]]
        .map(([prefix, name]) => {
            const hash = createHashHeader(name);
            return hash ? `${prefix} ${hash}_C` : null;
        })
        .filter(Boolean)
        .join(" ")
};

function getPool(url) {
    let pool = pools.get(url.origin);

    if (!pool) {
        pool = new Pool(url.origin, POOL_OPTIONS);
        pools.set(url.origin, pool);
    }

    return pool;
}

async function request(input, method, options = {}) {
    let url;

    try {
        url = input instanceof URL ? input : new URL(input);
    } catch {
        throw new Error("Invalid URL");
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("Unsupported protocol");
    }

    const headers = {
        ...DEFAULT_HEADERS,
        ...options.headers
    };

    if (options.cookies) {
        headers.cookie = [
            headers.cookie,
             ...Object.entries(options.cookies).map(([name, value]) => `${name}=${value}`)
        ].filter(Boolean).join("; ");
    }

    let body = options.body;

    if (options.json !== undefined) {
        body = JSON.stringify(options.json);

        if (!Object.keys(headers).some(key => key.toLowerCase() === "content-type")) {
            headers["content-type"] = "application/json";
        }
    }

    if (body != null && !Buffer.isBuffer(body) && typeof body !== "string") {
        body = String(body);
    }

    const timeout = options.timeout ?? 30_000;

    for (let redirects = 0; ; redirects++) {
        const response = await getPool(url).request({
            path: url.pathname + url.search,
            method,
            headers,
            body,
            headersTimeout: timeout,
            bodyTimeout: timeout
        });

        const statusCode = response.statusCode;
        const location = response.headers.location;

        if (location && REDIRECTS.has(statusCode) && redirects < 5) {
            await response.body.dump();

            if (
                statusCode === 303 ||
                ((statusCode === 301 || statusCode === 302) && method === "POST")
            ) {
                method = "GET";
                body = undefined;

                for (const key of Object.keys(headers)) {
                    if (
                        key.toLowerCase() === "content-length" ||
                        key.toLowerCase() === "content-type"
                    ) {
                        delete headers[key];
                    }
                }
            }

            url = new URL(location, url);
            continue;
        }

        const type = options.responseType || "auto";
        const contentType = response.headers["content-type"] || "";

        let data;

        if (type === "buffer") {
            data = Buffer.from(await response.body.arrayBuffer());
        } else if (type === "json" || (type === "auto" && contentType.includes("application/json"))) {
            const text = await response.body.text();

            try {
                data = JSON.parse(text);
            } catch {
                throw new Error("Invalid JSON response");
            }
        } else if (type === "text" || type === "auto") {
            data = await response.body.text();
        } else {
            data = Buffer.from(await response.body.arrayBuffer());
        }

        return {
            statusCode,
            headers: response.headers,
            body: data,
            url: url.href,
            ok: statusCode >= 200 && statusCode < 300
        };
    }
}

export class HTTP {
    static get(url, options = {}) {
        return request(url, "GET", options);
    }

    static post(url, options = {}) {
        return request(url, "POST", options);
    }

    static async close() {
        await Promise.all([...pools.values()].map(pool => pool.close()));
        pools.clear();
    }
}