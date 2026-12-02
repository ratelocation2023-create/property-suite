/* Outside claude.ai there is no `claude` runtime. This shim gives the Plan Drawing Generator
   the two things it uses: downloads.save() and sample.json() (Claude via the user's own API key). */
(function (G) {
'use strict';
if (typeof G.claude !== 'undefined') return;
G.claude = {
  async use(name) {
    if (name === 'downloads') return { save: async ({ filename, data }) => Suite.download(data, filename) };
    if (name === 'sample') {
      if (!Suite.key(Suite.AKEY)) return null;
      return {
        limits: async () => ({ images: true }),
        json: (prompt, opt = {}) => Suite.claudeJSON(prompt, opt.images || [])
      };
    }
    return null;
  }
};
})(window);
