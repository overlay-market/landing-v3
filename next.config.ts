import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // The V1 withdraw page is a static folder in public/v1-withdraw/ that uses relative paths,
  // so the folder URL must resolve to its index.html.
  async redirects() {
    return [
      { source: "/v1-withdraw", destination: "/v1-withdraw/index.html", permanent: false },
      { source: "/withdraw", destination: "/v1-withdraw/index.html", permanent: false },
    ];
  },
};

export default nextConfig;
