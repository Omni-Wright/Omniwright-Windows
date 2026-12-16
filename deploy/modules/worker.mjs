export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      url.hostname !== "omniwright.in" ||
      !["GET", "HEAD"].includes(request.method)
    )
      return new Response("Not found", { status: 404 });
    if (
      !/^\/modules\/(?:windows|linux)-x64\/[a-f0-9]{64}\/(code|uiux|image|video)-\d+\.[0-9]\.\d{1,2}\.tar\.gz$/.test(
        url.pathname,
      )
    )
      return new Response("Not found", { status: 404 });
    const object = await env.MODULES.get(
      url.pathname.slice(1),
      request.method === "HEAD"
        ? { range: { offset: 0, length: 1 } }
        : undefined,
    );
    if (!object)
      return new Response("Module not found", {
        status: 404,
        headers: { "cache-control": "no-store" },
      });
    const headers = new Headers({
      "content-type": "application/gzip",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      etag: object.httpEtag,
      "content-length": String(object.size),
    });
    return new Response(request.method === "HEAD" ? null : object.body, {
      headers,
    });
  },
};
