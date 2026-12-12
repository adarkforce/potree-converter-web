// The sites that this page may exchange data with: its own, and the one that a
// cloud is read from when the link names it (/?octree=<address>, /?file=<address>).
{
  const asked = new URLSearchParams(location.search);
  // Where the countries of /?country=<name> are kept.
  const openLidarData = [".", ".dualstack.", "-"].map((way) => `https://open-lidar-data.s3${way}eu-central-1.amazonaws.com https://s3${way}eu-central-1.amazonaws.com/open-lidar-data/`).join(" ");
  const countries = { netherlands: openLidarData, denmark: openLidarData, switzerland: openLidarData };
  const country = asked.get("country") ?? "";
  const ofCountry = Object.hasOwn(countries, country) ? countries[country] : "";
  const address = asked.get("octree") ?? asked.get("file");
  const origin = address && URL.canParse(address, location.href) ? new URL(address, location.href).origin : "";
  // A host can have a semicolon in it, which would begin another rule.
  const site = /^https?:\/\/[\w.-]+(:\d+)?$/.test(origin) ? origin : "";
  // A link to a file often leads on to another site, which nobody can name beforehand.
  const others = asked.has("file") && !asked.has("octree") ? "https:" : "";
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `connect-src 'self' ${site} ${others} ${ofCountry}`;
  document.head.append(policy);
  // The line to them takes a while to open, and the page a while to know what to ask.
  for (const address of `${site} ${ofCountry}`.split(" ").filter(Boolean)) {
    document.head.append(Object.assign(document.createElement("link"), { rel: "preconnect", crossOrigin: "anonymous", href: address }));
  }
}
