/** @type {import('next').NextConfig} */
const nextConfig = {
  // ponytail: silences workspace-root warning from parent-dir lockfile detection
  turbopack: {
    root: import.meta.dirname,
  },
  async headers() {
    const isDev = process.env.NODE_ENV !== 'production';
    const scriptSrc = isDev
      ? "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://apis.google.com;"
      : "script-src 'self' 'unsafe-inline' https://apis.google.com;";

    const cspHeader = `
      default-src 'self';
      ${scriptSrc}
      style-src 'self' 'unsafe-inline';
      img-src 'self' blob: data: https://images.unsplash.com https://lh3.googleusercontent.com;
      font-src 'self' data:;
      connect-src 'self' https://*.firebaseio.com https://*.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://script.google.com https://script.googleusercontent.com;
      frame-src 'self' https://*.firebaseapp.com https://accounts.google.com;
      base-uri 'self';
      form-action 'self';
      object-src 'none';
      frame-ancestors 'none';
    `.replace(/\s{2,}/g, ' ').trim();

    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: cspHeader },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
