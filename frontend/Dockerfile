FROM nginx:alpine
COPY frontend/ /usr/share/nginx/html/
# nginx.conf ships alongside the site files above but nginx:alpine doesn't load it from there on
# its own — without this it silently falls back to the image's default server block (no
# multi-domain routing, no rate limiting). Replaces the default vhost so it actually takes effect.
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
# Content-hash ?v= stamps (long browser caching that never serves old code) and gzip -9 twins of
# pages/scripts/styles (served by nginx gzip_static). See frontend/tools/build-assets.sh.
RUN sh /usr/share/nginx/html/tools/build-assets.sh /usr/share/nginx/html
EXPOSE 80
