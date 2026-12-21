import express from "express";
import { getVideo, session } from "./src/index.js";

await session.ready;

const app = express();
const hosts = ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtu.be"];

app.get("/yt/get", async (req, res) => {
    try {
        if (typeof req.query.url !== "string")
            throw new Error("URL is required");

        const url = new URL(req.query.url);

        if (!hosts.includes(url.hostname.toLowerCase()))
            throw new Error("Invalid YouTube URL");

        const id = url.hostname.includes("youtu.be")
            ? url.pathname.split("/").filter(Boolean)[0]
            : url.searchParams.get("v") || url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)?.[1];

        if (!id || !/^[\w-]{11}$/.test(id))
            throw new Error("Invalid YouTube video ID");

        res.json(await getVideo(id));
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

app.listen(3000);