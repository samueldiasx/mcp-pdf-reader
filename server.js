import fs from 'fs';
import path from 'path';
import { execSync, spawnSync } from 'child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

function cleanText(text) {
  return text
    .replace(/\r\n/g, '\n')          // normaliza quebras de linha
    .replace(/[ \t]+$/gm, '')         // remove espaços/tabs no fim de cada linha
    .replace(/\n{3,}/g, '\n\n')       // colapsa mais de 2 linhas em branco
    .replace(/\f/g, '\n---\n')        // substitui form feed (quebra de página) por separador legível
    .trim();
}

function getPdfMetadata(filePath) {
  try {
    const result = spawnSync('pdfinfo', [filePath], { encoding: 'utf-8' });
    if (result.status !== 0 || result.error) return null;
    const metadata = {};
    for (const line of result.stdout.split('\n')) {
      const [key, ...rest] = line.split(':');
      if (key && rest.length) metadata[key.trim()] = rest.join(':').trim();
    }
    return metadata;
  } catch {
    return null;
  }
}

const server = new Server(
  {
    name: 'pdf-reader',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'list_pdfs',
      description: 'Lista todos os arquivos PDF de um diretório',
      inputSchema: {
        type: 'object',
        properties: {
          directory: {
            type: 'string',
            description: 'Diretório contendo arquivos PDF',
          },
        },
        required: ['directory'],
      },
    },
    {
      name: 'read_pdf',
      description: 'Extrai texto e metadados de um arquivo PDF',
      inputSchema: {
        type: 'object',
        properties: {
          file: {
            type: 'string',
            description: 'Caminho completo do arquivo PDF',
          },
          page_start: {
            type: 'number',
            description: 'Página inicial (opcional, padrão: primeira página)',
          },
          page_end: {
            type: 'number',
            description: 'Página final (opcional, padrão: última página)',
          },
        },
        required: ['file'],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (name === 'list_pdfs') {
    const dir = args.directory;
    if (!fs.existsSync(dir)) {
      throw new Error(`Diretório não encontrado: ${dir}`);
    }
    const files = fs
      .readdirSync(dir)
      .filter(file => file.toLowerCase().endsWith('.pdf'))
      .map(file => path.join(dir, file));

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(files, null, 2),
        },
      ],
    };
  }

  if (name === 'read_pdf') {
    const filePath = args.file;

    if (!fs.existsSync(filePath)) {
      throw new Error(`Arquivo não encontrado: ${filePath}`);
    }

    const pdftextArgs = ['-enc', 'UTF-8', '-q'];
    if (args.page_start) pdftextArgs.push('-f', String(args.page_start));
    if (args.page_end) pdftextArgs.push('-l', String(args.page_end));
    pdftextArgs.push(filePath, '-');

    const result = spawnSync('pdftotext', pdftextArgs, {
      encoding: 'utf-8',
      maxBuffer: 20 * 1024 * 1024,
    });

    if (result.error) {
      throw new Error(`Erro ao executar pdftotext: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(`pdftotext falhou com código ${result.status}: ${result.stderr}`);
    }

    const text = cleanText(result.stdout);
    const metadata = getPdfMetadata(filePath);

    let output = '';
    if (metadata) {
      const info = [];
      if (metadata['Title']) info.push(`Título: ${metadata['Title']}`);
      if (metadata['Pages']) info.push(`Páginas: ${metadata['Pages']}`);
      if (metadata['Author']) info.push(`Autor: ${metadata['Author']}`);
      if (metadata['CreationDate']) info.push(`Criado em: ${metadata['CreationDate']}`);
      if (info.length) output += `[Metadados]\n${info.join('\n')}\n\n`;
    }
    output += text;

    return {
      content: [
        {
          type: 'text',
          text: output,
        },
      ],
    };
  }

  throw new Error(`Ferramenta não encontrada: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);