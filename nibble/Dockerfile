FROM node:24-alpine
# reads the print in photos
RUN apk add --no-cache tesseract-ocr tesseract-ocr-data-eng tesseract-ocr-data-osd
WORKDIR /app
COPY *.mjs ./
COPY www ./www
CMD ["node", "server.mjs"]
