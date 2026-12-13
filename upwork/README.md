# Integração Upwork: busca de vagas pelo seu currículo

Busca vagas novas no Upwork pela **API oficial**, joga fora tudo o que não é a sua área
ou que tem cliente/orçamento ruim e dá uma **nota de 0 a 100** a cada vaga. O resultado
é um relatório em `resultados/vagas-AAAA-MM-DD.md`, com o link direto para propor.

O que entra no filtro está em `perfil-busca.json` e foi montado a partir do seu currículo:
n8n, Make, ManyChat, agentes de IA no WhatsApp/Instagram, follow-up e qualificação
de lead, CRM/RD Station e Supabase.

## Como a nota é calculada

| Parte | Pontos | O que olha |
|---|---|---|
| Aderência ao currículo | até 45 | palavras do seu nicho no título, na descrição e nas habilidades (no título valem o dobro) |
| Qualidade do cliente | até 20 | quanto já gastou, quantas pessoas contratou, nota do cliente |
| Concorrência | até 15 | quanto menos propostas, mais pontos |
| Orçamento | até 10 | valor por hora ou preço fixo |
| Recência | até 10 | vaga de poucas horas atrás vale mais |

**Descartadas na hora:** pedem inglês fluente ou calls diárias, são de outra área
(app mobile, design, vídeo, treino de modelo de ML, cripto…), têm mais de 3 dias,
mais de 30 propostas, orçamento menor que US$ 150 (fixo) ou US$ 15/h, ou o cliente
nunca pagou ninguém ou não tem pagamento verificado.

Todos esses limites podem ser mudados em `perfil-busca.json`, sem mexer no código.

## Passo 1: pedir a chave da API (uma vez)

1. Entre no Upwork, abra o **API Center** em **https://www.upwork.com/developer/keys/** e peça uma nova chave.
2. Preencha:
   - **Project name:** `Personal job search`
   - **Description:** `Personal tool to search marketplace job postings that match my skills, for my own use only.`
   - **Callback URL:** `http://localhost:3000/callback`
   - **Escopos:** marque **Common Entities - Read-Only Access** e **Read marketplace Job Postings**
3. O Upwork analisa o pedido. Pode levar alguns dias, e ele pode recusar contas novas
   ou pedir mais detalhes. Se recusar, use as buscas salvas do `ESTRATEGIA.md` até ser aprovado.
4. Quando aprovar, copie o **Key** e o **Secret**.

## Passo 2: configurar e conectar (no seu computador)

Precisa do Node.js 18 ou mais novo (https://nodejs.org).

```bash
cd upwork
cp .env.exemplo .env              # cole o Key e o Secret no .env
node busca-vagas.mjs conectar     # abre o link, você autoriza, pronto
```

O `.env` e os tokens ficam só no seu computador. O `.gitignore` impede que eles
subam para o GitHub.

## Passo 3: buscar

```bash
node busca-vagas.mjs buscar
```

Rode **2 a 3 vezes por dia** (manhã, almoço e começo da noite no horário do Brasil,
quando os clientes dos EUA e da Europa estão postando). As vagas já vistas não se
repetem. Para ver tudo de novo: `node busca-vagas.mjs buscar --todas`.

Para rodar sozinho todo dia às 9h, 13h e 19h (Linux/Mac, `crontab -e`):
```
0 9,13,19 * * * cd /caminho/para/CRM/upwork && node busca-vagas.mjs buscar
```
No Windows, use o Agendador de Tarefas com o mesmo comando.

## Limitações conhecidas da API do Upwork

- Cada busca devolve só a primeira página (cerca de 10 vagas mais recentes). O
  parâmetro de paginação dá erro no servidor do Upwork. Por isso há 17 buscas
  diferentes e vale rodar várias vezes por dia.
- A API **não** tem filtro de data. O filtro de "até 3 dias" é aplicado pelo script.
- Se a sua chave não liberar os campos de verificação de pagamento e nota do cliente,
  o script avisa e continua sem eles.
- A API só **lê** vagas. Ela não envia proposta por você, e isso é de propósito:
  proposta boa é escrita para cada vaga (veja `ESTRATEGIA.md`).
