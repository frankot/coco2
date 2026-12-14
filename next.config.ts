import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60,
    deviceSizes: [320, 384, 420, 640, 750, 828, 1080, 1200, 1920],
    imageSizes: [32, 48, 64, 80, 96, 128, 192, 256, 320, 384],
  },

  poweredByHeader: false,
  reactStrictMode: true,
  compress: true,
  productionBrowserSourceMaps: false,
  compiler: {
    removeConsole: process.env.NODE_ENV === "production",
  },
  typescript: {
    ignoreBuildErrors: false,
  },

  // Empty turbopack config to silence the warning (most apps work without config)
  turbopack: {},

  // Redirects handled by middleware.ts (see docs/url-migration-plan.md)

  experimental: {
    serverActions: {
      bodySizeLimit: "4.5mb",
    },
  },

  // CORS headers removed — frontend and API are same-origin (no cross-origin auth needed)
};

export default nextConfig;
