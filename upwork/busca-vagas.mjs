#!/usr/bin/env node
// Busca de vagas no Upwork filtrada pelo currículo do Kaique.
// Node 18 ou mais novo, sem dependências.
//
//   node busca-vagas.mjs conectar             autoriza a sua conta Upwork (uma vez só)
//   node busca-vagas.mjs buscar               busca, filtra e gera o relatório
//   node busca-vagas.mjs buscar --todas       mostra também as vagas já vistas antes
//   node busca-vagas.mjs avaliar <arquivo>    aplica a nota a um JSON de vagas salvo (teste)
//
// Credenciais em upwork/.env (veja .env.exemplo).

import { createServer } from "node:http";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PASTA = dirname(fileURLToPath(import.meta.url));
const DADOS = join(PASTA, ".dados");
const ARQ_TOKENS = join(DADOS, "tokens.json");
const ARQ_VISTOS = join(DADOS, "vistos.json");
const ARQ_PERFIL = join(PASTA, "perfil-busca.json");
const PASTA_RESULTADOS = join(PASTA, "resultados");

const URL_AUTORIZAR = "https://www.upwork.com/ab/account-security/oauth2/authorize";
const URL_TOKEN = "https://www.upwork.com/api/v3/oauth2/token";
const URL_GRAPHQL = "https://api.upwork.com/graphql";

// ---------- configuração ----------

function carregarEnv() {
  const arq = join(PASTA, ".env");
  if (existsSync(arq) && typeof process.loadEnvFile === "function") process.loadEnvFile(arq);
  const cfg = {
    clientId: process.env.UPWORK_CLIENT_ID,
    clientSecret: process.env.UPWORK_CLIENT_SECRET,
    redirectUri: process.env.UPWORK_REDIRECT_URI || "http://localhost:3000/callback",
  };
  if (!cfg.clientId || !cfg.clientSecret) {
    sair("Faltam UPWORK_CLIENT_ID e UPWORK_CLIENT_SECRET no arquivo upwork/.env (veja README.md, passo 1).");
  }
  return cfg;
}

function sair(msg) {
  console.error(`\n✖ ${msg}\n`);
  process.exit(1);
}

async function lerJson(arq, padrao) {
  if (!existsSync(arq)) return padrao;
  return JSON.parse(await readFile(arq, "utf8"));
}

async function salvarJson(arq, dados) {
  await mkdir(dirname(arq), { recursive: true });
  const tmp = `${arq}.tmp`;
  await writeFile(tmp, JSON.stringify(dados, null, 2));
  await rename(tmp, arq);
}

// ---------- OAuth ----------

async function pedirToken(cfg, params) {
  const corpo = new URLSearchParams({ ...params, client_id: cfg.clientId, client_secret: cfg.clientSecret });
  const resp = await fetch(URL_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: corpo.toString(),
  });
  const texto = await resp.text();
  if (!resp.ok) throw new Error(`Upwork recusou o token (${resp.status}): ${texto.slice(0, 300)}`);
  const d = JSON.parse(texto);
  if (!d.access_token) throw new Error(`Resposta de token incompleta: ${Object.keys(d).join(", ")}`);
  const tokens = {
    accessToken: d.access_token,
    refreshToken: d.refresh_token,
    expiraEm: Date.now() + (d.expires_in ?? 3600) * 1000,
  };
  await salvarJson(ARQ_TOKENS, tokens);
  return tokens;
}

async function tokenValido(cfg) {
  const t = await lerJson(ARQ_TOKENS, null);
  if (!t) sair("Você ainda não conectou a sua conta. Rode: node busca-vagas.mjs conectar");
  if (Date.now() + 5 * 60_000 < t.expiraEm) return t.accessToken;
  try {
    return (await pedirToken(cfg, { grant_type: "refresh_token", refresh_token: t.refreshToken })).accessToken;
  } catch (e) {
    sair(`Não consegui renovar o acesso (${e.message}). Rode de novo: node busca-vagas.mjs conectar`);
  }
}

async function conectar() {
  const cfg = carregarEnv();
  const url = new URL(URL_AUTORIZAR);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", cfg.redirectUri);

  const porta = Number(new URL(cfg.redirectUri).port || 80);
  const caminho = new URL(cfg.redirectUri).pathname;

  const servidor = createServer(async (req, res) => {
    const u = new URL(req.url, cfg.redirectUri);
    if (u.pathname !== caminho) return res.writeHead(404).end();
    const code = u.searchParams.get("code");
    if (!code) return res.writeHead(400).end("Faltou o código de autorização.");
    try {
      await pedirToken(cfg, { grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end("<h1>Conta conectada!</h1><p>Pode fechar esta aba e voltar ao terminal.</p>");
      console.log("\n✔ Conta conectada. Agora rode: node busca-vagas.mjs buscar\n");
    } catch (e) {
      res.writeHead(500).end("Falhou. Veja o terminal.");
      console.error(`\n✖ ${e.message}\n`);
      process.exitCode = 1;
    }
    setTimeout(() => servidor.close(), 500);
  });

  servidor.listen(porta, () => {
    console.log("\nAbra este link no navegador e autorize o acesso:\n");
    console.log(url.toString());
    console.log(`\nAguardando a resposta do Upwork em ${cfg.redirectUri} ...`);
  });
}

// ---------- busca ----------

const CAMPOS_BASE = `
  id ciphertext title description publishedDateTime experienceLevel duration engagement
  amount { rawValue currency displayValue }
  hourlyBudgetMin { rawValue currency displayValue }
  hourlyBudgetMax { rawValue currency displayValue }
  skills { name prettyName }
  totalApplicants
  applied
`;
const CLIENTE_BASE = `totalHires totalReviews totalSpent { rawValue currency displayValue } location { country }`;
const CLIENTE_EXTRA = `totalPostedJobs totalFeedback verificationStatus`;

function montarConsulta(completa) {
  return `
query buscarVagas(
  $filtro: MarketplaceJobPostingsSearchFilter,
  $tipo: MarketplaceJobPostingSearchType,
  $ordem: [MarketplaceJobPostingSearchSortAttribute]
) {
  marketplaceJobPostingsSearch(marketPlaceJobFilter: $filtro, searchType: $tipo, sortAttributes: $ordem) {
    totalCount
    edges { node { ${CAMPOS_BASE} client { ${CLIENTE_BASE} ${completa ? CLIENTE_EXTRA : ""} } } }
  }
}`;
}

// Alguns campos extras (verificação de pagamento, nota do cliente) podem
// não estar liberados para a sua chave. Se o Upwork reclamar, a busca é
// refeita só com os campos garantidos.
let modoCompleto = true;

async function consultar(token, termo, filtros) {
  const filtro = { searchExpression_eq: termo };
  if (modoCompleto && filtros.apenasPagamentoVerificado) filtro.verifiedPaymentOnly_eq = true;

  const resp = await fetch(URL_GRAPHQL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      query: montarConsulta(modoCompleto),
      variables: { filtro, tipo: "USER_JOBS_SEARCH", ordem: [{ field: "RECENCY" }] },
    }),
  });
  const texto = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${texto.slice(0, 300)}`);
  const json = JSON.parse(texto);

  if (json.errors?.length) {
    const msg = json.errors.map((e) => e.message).join(" | ");
    if (modoCompleto) {
      console.warn(`  (campos extras recusados pelo Upwork, seguindo sem eles: ${msg.slice(0, 160)})`);
      modoCompleto = false;
      return consultar(token, termo, filtros);
    }
    if (/scope|permission/i.test(msg)) {
      sair(`A sua chave da API não tem permissão para ler vagas. No API Center, ative os escopos
"Common Entities - Read-Only Access" e "Read marketplace Job Postings" e rode "conectar" de novo.
Detalhe: ${msg}`);
    }
    throw new Error(msg);
  }
  return json.data.marketplaceJobPostingsSearch.edges.map((e) => e.node);
}

// ---------- nota (0 a 100) ----------

const verificado = (s) => !!s && /verified/i.test(s) && !/not|un/i.test(s);
const num = (m) => (m?.rawValue != null ? Number(m.rawValue) : null);
const minusc = (s) => (s || "").toLowerCase();

export function avaliar(vaga, perfil, agora = Date.now()) {
  const f = perfil.filtros;
  const titulo = minusc(vaga.title);
  const texto = `${titulo} ${minusc(vaga.description)} ${(vaga.skills || []).map((s) => minusc(s.prettyName || s.name)).join(" ")}`;
  const motivos = [];

  // 1. Descartes: fora do que você faz, ou cliente/vaga fraca
  const proibida = perfil.palavrasExcluir.find((p) => texto.includes(p));
  if (proibida) return { nota: 0, descartada: `fora do seu perfil ("${proibida}")` };

  const horas = (agora - Date.parse(vaga.publishedDateTime)) / 3_600_000;
  if (horas > f.diasMax * 24) return { nota: 0, descartada: `publicada há mais de ${f.diasMax} dias` };

  const propostas = vaga.totalApplicants;
  if (propostas != null && propostas > f.propostasMax) return { nota: 0, descartada: `${propostas} propostas` };

  const c = vaga.client || {};
  const gasto = num(c.totalSpent) ?? 0;
  if (gasto < f.gastoClienteMin) return { nota: 0, descartada: "cliente nunca pagou ninguém" };
  if ((c.totalHires ?? 0) < f.contratacoesClienteMin) return { nota: 0, descartada: "cliente sem contratações" };
  if (c.verificationStatus && f.apenasPagamentoVerificado && !verificado(c.verificationStatus)) {
    return { nota: 0, descartada: "pagamento do cliente não verificado" };
  }

  const fixo = num(vaga.amount) ?? 0;
  const horaMax = num(vaga.hourlyBudgetMax) ?? num(vaga.hourlyBudgetMin);
  const porHora = horaMax != null && horaMax > 0;
  if (porHora && horaMax < f.valorHoraMin) return { nota: 0, descartada: `paga só US$ ${horaMax}/h` };
  if (!porHora && fixo > 0 && fixo < f.precoFixoMin) return { nota: 0, descartada: `orçamento de só US$ ${fixo}` };

  // 2. Aderência ao currículo (até 45 pontos)
  let aderencia = 0;
  const achadas = [];
  for (const [palavra, peso] of Object.entries(perfil.palavrasFortes)) {
    if (texto.includes(palavra)) {
      aderencia += titulo.includes(palavra) ? peso * 2 : peso;
      achadas.push(palavra);
    }
  }
  aderencia = Math.min(45, aderencia);
  if (aderencia < 12) return { nota: 0, descartada: "pouca relação com o que você faz" };
  motivos.push(`combina com: ${achadas.slice(0, 6).join(", ")}`);

  // 3. Qualidade do cliente (até 20)
  let cliente = 0;
  if (gasto >= 10_000) cliente += 10; else if (gasto >= 1_000) cliente += 7; else cliente += 3;
  if ((c.totalHires ?? 0) >= 5) cliente += 5; else if ((c.totalHires ?? 0) >= 2) cliente += 3;
  if (c.totalFeedback != null && c.totalFeedback >= 4.5) cliente += 5;
  else if (verificado(c.verificationStatus)) cliente += 3;
  motivos.push(`cliente gastou US$ ${Math.round(gasto)} e contratou ${c.totalHires ?? 0}x`);

  // 4. Concorrência (até 15)
  let concorrencia = 8;
  if (propostas != null) concorrencia = propostas < 5 ? 15 : propostas < 10 ? 11 : propostas < 20 ? 6 : 2;
  if (propostas != null) motivos.push(`${propostas} propostas`);

  // 5. Orçamento (até 10)
  let orcamento = 3;
  if (porHora) orcamento = horaMax >= 35 ? 10 : horaMax >= 25 ? 7 : 4;
  else if (fixo >= 1000) orcamento = 10;
  else if (fixo >= 500) orcamento = 7;
  else if (fixo >= f.precoFixoMin) orcamento = 4;

  // 6. Recência (até 10)
  const recencia = horas < 6 ? 10 : horas < 24 ? 7 : horas < 48 ? 4 : 2;

  return { nota: Math.round(aderencia + cliente + concorrencia + orcamento + recencia), motivos };
}

function valorTexto(v) {
  const max = v.hourlyBudgetMax?.displayValue, min = v.hourlyBudgetMin?.displayValue;
  if (num(v.hourlyBudgetMax) || num(v.hourlyBudgetMin)) return `${min ?? "?"}–${max ?? "?"}/h`;
  if (num(v.amount)) return `${v.amount.displayValue} fixo`;
  return "a combinar";
}

function relatorio(lista, descartes, data) {
  const linhas = [
    `# Vagas Upwork: ${data}`,
    "",
    `${lista.length} vagas boas · ${descartes} descartadas pelos filtros.`,
    "Proponha primeiro nas de nota mais alta. Abaixo de 70, só se sobrar Connects.",
    "",
  ];
  for (const { vaga, nota, motivos } of lista) {
    linhas.push(
      `## ${nota} · ${vaga.title}`,
      `- **Valor:** ${valorTexto(vaga)} · **Nível:** ${vaga.experienceLevel ?? "-"} · **País do cliente:** ${vaga.client?.location?.country ?? "-"}`,
      `- **Publicada:** ${new Date(vaga.publishedDateTime).toLocaleString("pt-BR")}`,
      `- **Por quê:** ${motivos.join(" · ")}`,
      `- **Link:** https://www.upwork.com/jobs/${vaga.ciphertext}`,
      "",
      `> ${(vaga.description || "").replace(/\s+/g, " ").slice(0, 400)}…`,
      ""
    );
  }
  return linhas.join("\n");
}

async function processar(vagas, perfil, { todas }) {
  const vistos = new Set(await lerJson(ARQ_VISTOS, []));
  const unicas = new Map();
  for (const v of vagas) if (!unicas.has(v.ciphertext)) unicas.set(v.ciphertext, v);

  const boas = [];
  let descartes = 0;
  for (const vaga of unicas.values()) {
    if (vaga.applied) continue;
    if (!todas && vistos.has(vaga.ciphertext)) continue;
    const r = avaliar(vaga, perfil);
    if (r.descartada || r.nota < perfil.filtros.notaMinima) { descartes++; continue; }
    boas.push({ vaga, ...r });
  }
  boas.sort((a, b) => b.nota - a.nota);

  const data = new Date().toISOString().slice(0, 10);
  await mkdir(PASTA_RESULTADOS, { recursive: true });
  const arqMd = join(PASTA_RESULTADOS, `vagas-${data}.md`);
  await writeFile(arqMd, relatorio(boas, descartes, data));
  await writeFile(join(PASTA_RESULTADOS, `vagas-${data}.json`), JSON.stringify(boas, null, 2));
  await salvarJson(ARQ_VISTOS, [...new Set([...vistos, ...unicas.keys()])].slice(-5000));

  console.log(`\n✔ ${boas.length} vagas boas (${descartes} descartadas). Relatório: ${arqMd}\n`);
  for (const { vaga, nota } of boas.slice(0, 10)) console.log(`  ${String(nota).padStart(3)}  ${vaga.title}`);
}

async function buscar({ todas }) {
  const cfg = carregarEnv();
  const perfil = await lerJson(ARQ_PERFIL, null);
  const token = await tokenValido(cfg);
  const todasVagas = [];
  for (const termo of perfil.buscas) {
    process.stdout.write(`Buscando "${termo}"... `);
    try {
      const vagas = await consultar(token, termo, perfil.filtros);
      todasVagas.push(...vagas);
      console.log(`${vagas.length}`);
    } catch (e) {
      console.log(`erro: ${e.message.slice(0, 200)}`);
    }
    await new Promise((r) => setTimeout(r, 600)); // não sobrecarregar a API
  }
  await processar(todasVagas, perfil, { todas });
}

async function avaliarArquivo(arq) {
  if (!arq) sair("Informe o arquivo: node busca-vagas.mjs avaliar vagas.json");
  const perfil = await lerJson(ARQ_PERFIL, null);
  const dados = JSON.parse(await readFile(arq, "utf8"));
  const vagas = Array.isArray(dados) ? dados : dados.edges?.map((e) => e.node) ?? [];
  await processar(vagas, perfil, { todas: true });
}

// ---------- entrada ----------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  const todas = process.argv.includes("--todas");
  const acoes = { conectar, buscar: () => buscar({ todas }), avaliar: () => avaliarArquivo(arg) };
  if (!acoes[cmd]) {
    console.log("Uso: node busca-vagas.mjs conectar | buscar [--todas] | avaliar <arquivo.json>");
    process.exit(cmd ? 1 : 0);
  }
  acoes[cmd]().catch((e) => sair(e.message));
}
