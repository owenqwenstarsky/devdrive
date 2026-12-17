export default {
  serverExternalPackages: ['@prisma/client', 'yauzl'],
  poweredByHeader: false,
  // Only takes effect if a proxy (middleware) file is added: Next buffers request bodies through it
  // with a 10 MB default, which would cut off uploads. Route handlers stream bodies themselves.
  experimental: { proxyClientMaxBodySize: '512mb' },
}
