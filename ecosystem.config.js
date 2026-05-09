module.exports = {
  apps: [{
    name: 'aura-backend',
    script: './dist/server.js',
    instances: 'max',
    exec_mode: 'cluster',
    max_memory_restart: '500M',
    env: {
      NODE_ENV: 'production',
      PORT: 3003
    },
    env_development: {
      NODE_ENV: 'development',
      PORT: 3003,
      watch: true,
      ignore_watch: ['node_modules', 'logs', 'uploads']
    },
    autorestart: true,
    kill_timeout: 5000,
    listen_timeout: 10000,
    shutdown_with_message: true,
    merge_logs: true,
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
    error_file: './logs/err.log',
    out_file: './logs/out.log',
    log_file: './logs/combined.log',
    time: true
  }]
}
