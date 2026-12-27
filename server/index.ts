import { createApp } from './app.ts'
import { startServer } from './serve.ts'

// Bun loads `.env` from the working directory on its own; no dotenv needed.
const PORT = Number(process.env.PORT ?? 3000)

startServer({ fetch: createApp().fetch, port: PORT })
console.log(`Server running on http://localhost:${PORT}`)
