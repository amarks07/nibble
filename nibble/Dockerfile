FROM node:24-alpine
WORKDIR /app
COPY server.mjs fetch.mjs recipe.mjs ./
COPY www ./www
CMD ["node", "server.mjs"]
