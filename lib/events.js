// Event bersama antar modul server (mis. koin berhasil diluncurkan → diteruskan ke browser lewat SSE).
import { EventEmitter } from 'node:events';

export const appEvents = new EventEmitter();
