/**
 * PM2 configuration — Controle Production
 *
 * Runs server/index.mjs: serves the production build (dist/) on http://localhost:5173 and on the
 * local network (http://<IP-of-this-PC>:5173), and stores every piece of data in the SQLite
 * file data/annotator.db (permanent, shared by all devices).
 *
 *   npm run build                       # rebuild after an update of the code
 *   pm2 start ecosystem.config.cjs      # start
 *   pm2 save                            # remember the process list
 *   pm2 restart annotator | pm2 stop annotator | pm2 logs annotator | pm2 ls
 *
 * (".cjs" because package.json declares "type": "module"; PM2 needs CommonJS here.)
 */
module.exports = {
  apps: [
    {
      name: 'annotator',
      cwd: __dirname,
      // Local server: serves dist/ and stores all data in the SQLite file data/annotator.db
      script: 'server/index.mjs',
      interpreter: 'node',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      max_restarts: 10,
      restart_delay: 3000,
      watch: false,
      env: {
        NODE_ENV: 'production',
        PORT: '5173',
        HOST: '::', // IPv4 + IPv6, visible on the local network
        DB: 'data/annotator.db',
      },
      out_file: './logs/annotator-out.log',
      error_file: './logs/annotator-error.log',
      merge_logs: true,
      time: true,
    },
  ],
};
