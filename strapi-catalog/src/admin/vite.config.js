module.exports = (config) => ({
  ...config,
  build: {
    ...config.build,
    // Strapi serves media from public/uploads independently of the Admin.
    copyPublicDir: false,
    emptyOutDir: true,
  },
});
