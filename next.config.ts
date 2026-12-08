import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // The V1 withdraw page is a static folder in public/v1-withdraw/ that uses relative paths,
  // so the folder URL must resolve to its index.html.
  // The V1 withdraw page's files must never be mixed across versions in a browser cache.
  async headers() {
    return [{ source: "/v1-withdraw/:path*", headers: [{ key: "Cache-Control", value: "no-cache" }] }];
  },
  async redirects() {
    return [
      { source: "/v1-withdraw", destination: "/v1-withdraw/index.html", permanent: false },
      { source: "/withdraw", destination: "/v1-withdraw/index.html", permanent: false },
    ];
  },
};

export default nextConfig;
