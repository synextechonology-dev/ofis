import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  endOfMonth,
  endOfYear,
  format,
  parseISO,
  startOfMonth,
  startOfYear,
  subMonths,
} from "date-fns";
import { ChevronDown, FileDown, FileSpreadsheet, FileText, Users } from "lucide-react";
import { toast } from "sonner";

import { supabase, mensagemDeErro, type StatusNota, type TipoEmissao } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { KpiCard } from "@/components/kpi-card";
import { EmptyState } from "@/components/empty-state";
import { cn } from "@/lib/utils";
import { useEscritorio } from "@/lib/relatorio-cliente";
import { gerarPdfNotasPorCliente } from "@/lib/relatorio-notas-pdf";
import { NAO_INFORMADO, nomeDaPessoa, usePessoasEquipe } from "@/lib/equipe";
import { ORIGEM_LABEL, ORIGENS } from "@/lib/nf";
import type { OrigemPedido } from "@/lib/supabase";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/* ------------------------------------------------------------------ */
/* Tipos e utilidades                                                  */
/* ------------------------------------------------------------------ */

type LinhaBanco = {
  numero_nf: string;
  data_emissao: string;
  tipo_emissao: TipoEmissao;
  status: StatusNota;
  cliente_id: string | null;
  cliente_esporadico_id: string | null;
  emitida_por: string | null;
  origem_pedido: OrigemPedido | null;
  clientes: { nome: string; tipo_emissao: TipoEmissao } | null;
  clientes_esporadicos: { nome: string } | null;
};

type Nota = {
  numero: string;
  data: string; // yyyy-MM-dd
  tipo: TipoEmissao;
  status: StatusNota;
  emitidaPor: string | null;
  origem: OrigemPedido | null;
};

type ResumoPessoa = {
  chave: string;
  nome: string;
  total: number;
  autorizadas: number;
  naoAutorizadas: number;
  comercio: number;
  servico: number;
  rural: number;
};

type ResumoCliente = {
  chave: string;
  nome: string;
  tipoCliente: "Base" | "Esporádico";
  notas: Nota[];
  autorizadas: number;
  canceladas: number;
  denegadas: number;
  comercio: number;
  servico: number;
  rural: number;
  primeira: string;
  ultima: string;
};

const TIPO_ROTULO: Record<TipoEmissao, string> = {
  comercio: "Comércio",
  servico: "Serviço",
  rural: "Rural",
};
const STATUS_ROTULO: Record<StatusNota, string> = {
  autorizada: "Autorizada",
  cancelada: "Cancelada",
  denegada: "Denegada",
};
const TIPOS: TipoEmissao[] = ["comercio", "servico", "rural"];

type Periodo = "mes" | "mes-anterior" | "ano" | "tudo" | "personalizado";

function intervalo(p: Periodo, hoje: Date): { de: string; ate: string } | null {
  const f = (d: Date) => format(d, "yyyy-MM-dd");
  switch (p) {
    case "mes":
      return { de: f(startOfMonth(hoje)), ate: f(endOfMonth(hoje)) };
    case "mes-anterior": {
      const m = subMonths(hoje, 1);
      return { de: f(startOfMonth(m)), ate: f(endOfMonth(m)) };
    }
    case "ano":
      return { de: f(startOfYear(hoje)), ate: f(endOfYear(hoje)) };
    case "tudo":
      return { de: "", ate: "" };
    default:
      return null;
  }
}

const dataBr = (iso: string) => (iso ? format(parseISO(iso), "dd/MM/yyyy") : "");
const ordenarTexto = (a: string, b: string) =>
  a.localeCompare(b, "pt-BR", { sensitivity: "base", numeric: true });

/** Campo de CSV no padrão do Excel brasileiro (separador ";"). */
function campo(v: string | number) {
  const s = String(v);
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function baixarCsv(nome: string, linhas: (string | number)[][]) {
  // BOM para o Excel reconhecer os acentos; CRLF como o Excel espera.
  const texto = "﻿" + linhas.map((l) => l.map(campo).join(";")).join("\r\n");
  const blob = new Blob([texto], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Busca todas as notas do filtro, de 1.000 em 1.000 (limite por consulta da API do Supabase). */
async function buscarNotas(de: string, ate: string, tipos: TipoEmissao[]): Promise<LinhaBanco[]> {
  const pagina = 1000;
  const todas: LinhaBanco[] = [];
  for (let inicio = 0; ; inicio += pagina) {
    let q = supabase
      .from("notas_fiscais")
      .select(
        "numero_nf, data_emissao, tipo_emissao, status, cliente_id, cliente_esporadico_id, emitida_por, origem_pedido, clientes(nome, tipo_emissao), clientes_esporadicos(nome)",
      )
      .in("tipo_emissao", tipos)
      .order("data_emissao", { ascending: true })
      .order("id", { ascending: true })
      .range(inicio, inicio + pagina - 1);
    if (de) q = q.gte("data_emissao", de);
    if (ate) q = q.lte("data_emissao", ate);
    const { data, error } = await q;
    if (error) throw error;
    todas.push(...((data ?? []) as unknown as LinhaBanco[]));
    if (!data || data.length < pagina) break;
  }
  return todas;
}

function agrupar(linhas: LinhaBanco[]): ResumoCliente[] {
  const mapa = new Map<string, ResumoCliente & { tipoCadastro?: TipoEmissao }>();
  for (const l of linhas) {
    const esporadico = !!l.cliente_esporadico_id;
    const chave = (esporadico ? "e:" : "c:") + (l.cliente_esporadico_id ?? l.cliente_id ?? "?");
    const nome = (esporadico ? l.clientes_esporadicos?.nome : l.clientes?.nome) ?? "(sem cliente)";
    let r = mapa.get(chave);
    if (!r) {
      r = {
        chave,
        nome,
        tipoCliente: esporadico ? "Esporádico" : "Base",
        tipoCadastro: l.clientes?.tipo_emissao,
        notas: [],
        autorizadas: 0,
        canceladas: 0,
        denegadas: 0,
        comercio: 0,
        servico: 0,
        rural: 0,
        primeira: l.data_emissao,
        ultima: l.data_emissao,
      };
      mapa.set(chave, r);
    }
    r.notas.push({
      numero: l.numero_nf,
      data: l.data_emissao,
      tipo: l.tipo_emissao,
      status: l.status,
      emitidaPor: l.emitida_por,
      origem: l.origem_pedido,
    });
    if (l.status === "autorizada") r.autorizadas++;
    else if (l.status === "cancelada") r.canceladas++;
    else r.denegadas++;
    if (l.tipo_emissao === "comercio") r.comercio++;
    else if (l.tipo_emissao === "servico") r.servico++;
    else r.rural++;
    if (l.data_emissao < r.primeira) r.primeira = l.data_emissao;
    if (l.data_emissao > r.ultima) r.ultima = l.data_emissao;
  }
  const lista = [...mapa.values()];
  // Dois cadastros com o mesmo nome (ex.: comércio e rural): mostra qual é qual.
  const repetidos = new Map<string, number>();
  for (const r of lista) repetidos.set(r.nome.toLowerCase(), (repetidos.get(r.nome.toLowerCase()) ?? 0) + 1);
  for (const r of lista) {
    if ((repetidos.get(r.nome.toLowerCase()) ?? 0) > 1 && r.tipoCadastro)
      r.nome = `${r.nome} (cadastro ${TIPO_ROTULO[r.tipoCadastro].toLowerCase()})`;
  }
  return lista;
}

/* ------------------------------------------------------------------ */
/* Componente                                                          */
/* ------------------------------------------------------------------ */

export function RelatorioNotasPorCliente() {
  const hoje = useMemo(() => new Date(), []);
  const [periodo, setPeriodo] = useState<Periodo>("mes");
  const [de, setDe] = useState(() => intervalo("mes", hoje)!.de);
  const [ate, setAte] = useState(() => intervalo("mes", hoje)!.ate);
  const [tipos, setTipos] = useState<TipoEmissao[]>(TIPOS);
  const [ordem, setOrdem] = useState<"nome" | "total">("nome");
  const { data: escritorio } = useEscritorio();
  const { data: pessoas } = usePessoasEquipe();

  function escolherPeriodo(p: Periodo) {
    setPeriodo(p);
    const i = intervalo(p, hoje);
    if (i) {
      setDe(i.de);
      setAte(i.ate);
    }
  }

  function alternarTipo(t: TipoEmissao) {
    setTipos((atual) => {
      if (atual.includes(t)) return atual.length === 1 ? atual : atual.filter((x) => x !== t);
      return TIPOS.filter((x) => x === t || atual.includes(x));
    });
  }

  const intervaloInvalido = !!de && !!ate && de > ate;

  const { data, isLoading, error } = useQuery({
    queryKey: ["relatorio-notas-por-cliente", de, ate, tipos.join(",")],
    queryFn: () => buscarNotas(de, ate, tipos),
    enabled: !intervaloInvalido,
  });

  const clientes = useMemo(() => {
    const lista = agrupar(data ?? []);
    return ordem === "total"
      ? lista.sort((a, b) => b.notas.length - a.notas.length || ordenarTexto(a.nome, b.nome))
      : lista.sort((a, b) => ordenarTexto(a.nome, b.nome));
  }, [data, ordem]);

  const totais = useMemo(
    () => ({
      notas: clientes.reduce((s, c) => s + c.notas.length, 0),
      autorizadas: clientes.reduce((s, c) => s + c.autorizadas, 0),
      naoAutorizadas: clientes.reduce((s, c) => s + c.canceladas + c.denegadas, 0),
      umaNota: clientes.filter((c) => c.notas.length === 1).length,
    }),
    [clientes],
  );

  // Quantas notas cada pessoa emitiu (mesmo filtro de período e tipo).
  const porPessoa = useMemo(() => {
    const mapa = new Map<string, ResumoPessoa>();
    for (const l of data ?? []) {
      const chave = l.emitida_por ?? "";
      let p = mapa.get(chave);
      if (!p) {
        p = {
          chave,
          nome: nomeDaPessoa(pessoas, l.emitida_por),
          total: 0,
          autorizadas: 0,
          naoAutorizadas: 0,
          comercio: 0,
          servico: 0,
          rural: 0,
        };
        mapa.set(chave, p);
      }
      p.total++;
      if (l.status === "autorizada") p.autorizadas++;
      else p.naoAutorizadas++;
      p[l.tipo_emissao]++;
    }
    // Pessoas primeiro (mais notas no topo); "Não informado" sempre por último.
    return [...mapa.values()].sort(
      (a, b) => Number(a.chave === "") - Number(b.chave === "") || b.total - a.total || ordenarTexto(a.nome, b.nome),
    );
  }, [data, pessoas]);
  // Por onde chegaram os pedidos (canal), mesmo filtro.
  const porOrigem = useMemo(() => {
    const cont = new Map<OrigemPedido | "", number>();
    for (const l of data ?? []) cont.set(l.origem_pedido ?? "", (cont.get(l.origem_pedido ?? "") ?? 0) + 1);
    const lista = ORIGENS.filter((o) => cont.get(o)).map((o) => ({ chave: o, nome: ORIGEM_LABEL[o], total: cont.get(o)! }));
    lista.sort((a, b) => b.total - a.total);
    const sem = cont.get("") ?? 0;
    return sem ? [...lista, { chave: "", nome: NAO_INFORMADO, total: sem }] : lista;
  }, [data]);
  const semPessoa = porPessoa.find((p) => p.chave === "")?.total ?? 0;

  const rotuloPeriodo =
    de || ate ? `${de ? dataBr(de) : "início"} a ${ate ? dataBr(ate) : "hoje"}` : "todo o período";
  const sufixo = `${de || "inicio"}_a_${ate || "hoje"}`;

  function baixarResumo() {
    const linhas: (string | number)[][] = [
      [
        "Cliente",
        "Tipo de cliente",
        "Total de notas",
        "Autorizadas",
        "Canceladas",
        "Denegadas",
        "Comércio",
        "Serviço",
        "Rural",
        "Primeira nota",
        "Última nota",
      ],
      ...clientes.map((c) => [
        c.nome,
        c.tipoCliente,
        c.notas.length,
        c.autorizadas,
        c.canceladas,
        c.denegadas,
        c.comercio,
        c.servico,
        c.rural,
        dataBr(c.primeira),
        dataBr(c.ultima),
      ]),
      [],
      [`TOTAL (${clientes.length} clientes)`, "", totais.notas],
      [],
      ["Emitida por", "", "Total de notas", "Autorizadas", "Canceladas e denegadas", "", "Comércio", "Serviço", "Rural"],
      ...porPessoa.map((p) => [p.nome, "", p.total, p.autorizadas, p.naoAutorizadas, "", p.comercio, p.servico, p.rural]),
      [],
      ["Pedido veio por", "", "Total de notas"],
      ...porOrigem.map((o) => [o.nome, "", o.total]),
      [],
      [`Período: ${rotuloPeriodo} · Tipos: ${tipos.map((t) => TIPO_ROTULO[t]).join(", ")}`],
    ];
    baixarCsv(`ofis-notas-por-cliente-resumo_${sufixo}.csv`, linhas);
    toast.success(`Resumo baixado: ${clientes.length} clientes, ${totais.notas} notas.`);
  }

  function baixarDetalhado() {
    const linhas: (string | number)[][] = [
      [
        "Cliente",
        "Tipo de cliente",
        "Nº da NF",
        "Data de emissão",
        "Tipo de emissão",
        "Status",
        "Emitida por",
        "Pedido veio por",
      ],
    ];
    for (const c of [...clientes].sort((a, b) => ordenarTexto(a.nome, b.nome))) {
      const notas = [...c.notas].sort(
        (a, b) => a.data.localeCompare(b.data) || a.numero.localeCompare(b.numero, "pt-BR", { numeric: true }),
      );
      for (const n of notas)
        linhas.push([
          c.nome,
          c.tipoCliente,
          n.numero,
          dataBr(n.data),
          TIPO_ROTULO[n.tipo],
          STATUS_ROTULO[n.status],
          nomeDaPessoa(pessoas, n.emitidaPor),
          n.origem ? ORIGEM_LABEL[n.origem] : NAO_INFORMADO,
        ]);
    }
    baixarCsv(`ofis-notas-por-cliente-detalhado_${sufixo}.csv`, linhas);
    toast.success(`Detalhado baixado: ${totais.notas} notas.`);
  }

  function baixarPdf(detalhado: boolean) {
    try {
      const doc = gerarPdfNotasPorCliente({
        clientes,
        periodo: rotuloPeriodo,
        tipos: tipos.map((t) => TIPO_ROTULO[t]).join(", "),
        detalhado,
        escritorio,
      });
      doc.save(`ofis-notas-por-cliente${detalhado ? "-com-notas" : ""}_${sufixo}.pdf`);
      toast.success(`PDF baixado: ${clientes.length} clientes, ${totais.notas} notas.`);
    } catch {
      toast.error("Não foi possível gerar o PDF. Tente de novo.");
    }
  }

  const vazio = !isLoading && !error && clientes.length === 0;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">Notas por cliente</h1>
          <p className="text-sm text-muted-foreground">
            Todos os clientes com nota emitida no período, mesmo os que têm uma nota só. Baixe em
            PDF ou em CSV para abrir no Excel.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" disabled={!clientes.length}>
                <FileText />
                Baixar PDF
                <ChevronDown className="opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem onSelect={() => baixarPdf(false)}>
                <div>
                  <div className="font-medium">Resumo por cliente</div>
                  <div className="text-xs text-muted-foreground">Uma linha por cliente, com o total</div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => baixarPdf(true)}>
                <div>
                  <div className="font-medium">Resumo + todas as notas</div>
                  <div className="text-xs text-muted-foreground">
                    Inclui a lista de notas de cada cliente
                  </div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" onClick={baixarDetalhado} disabled={!clientes.length}>
            <FileSpreadsheet />
            Baixar CSV detalhado
          </Button>
          <Button onClick={baixarResumo} disabled={!clientes.length}>
            <FileDown />
            Baixar CSV resumo
          </Button>
        </div>
      </header>

      <Card className="rounded-lg border-border shadow-card">
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="w-48 space-y-1.5">
            <Label htmlFor="rnc-periodo">Período</Label>
            <Select value={periodo} onValueChange={(v) => escolherPeriodo(v as Periodo)}>
              <SelectTrigger id="rnc-periodo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="mes">Este mês</SelectItem>
                <SelectItem value="mes-anterior">Mês passado</SelectItem>
                <SelectItem value="ano">Este ano</SelectItem>
                <SelectItem value="tudo">Todo o período</SelectItem>
                <SelectItem value="personalizado">Personalizado</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="w-40 space-y-1.5">
            <Label htmlFor="rnc-de">De</Label>
            <Input
              id="rnc-de"
              type="date"
              value={de}
              onChange={(e) => {
                setDe(e.target.value);
                setPeriodo("personalizado");
              }}
              aria-invalid={intervaloInvalido || undefined}
            />
          </div>
          <div className="w-40 space-y-1.5">
            <Label htmlFor="rnc-ate">Até</Label>
            <Input
              id="rnc-ate"
              type="date"
              value={ate}
              onChange={(e) => {
                setAte(e.target.value);
                setPeriodo("personalizado");
              }}
              aria-invalid={intervaloInvalido || undefined}
            />
          </div>
          <div className="space-y-1.5">
            <span className="text-sm font-medium">Tipo de emissão</span>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Tipo de emissão">
              {TIPOS.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tipos.includes(t)}
                  onClick={() => alternarTipo(t)}
                  className="inline-flex h-10 items-center rounded-md border border-border px-3 text-sm text-muted-foreground transition-colors hover:text-foreground aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                >
                  {TIPO_ROTULO[t]}
                </button>
              ))}
            </div>
          </div>
          <div className="ml-auto w-44 space-y-1.5">
            <Label htmlFor="rnc-ordem">Ordenar por</Label>
            <Select value={ordem} onValueChange={(v) => setOrdem(v as "nome" | "total")}>
              <SelectTrigger id="rnc-ordem">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nome">Nome do cliente</SelectItem>
                <SelectItem value="total">Mais notas</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {intervaloInvalido ? (
            <p className="w-full text-sm text-destructive">
              A data inicial está depois da data final.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard label="Clientes com nota" value={clientes.length} loading={isLoading} rodape={rotuloPeriodo} />
        <KpiCard label="Notas emitidas" value={totais.notas} loading={isLoading} rodape={tipos.map((t) => TIPO_ROTULO[t]).join(" · ")} />
        <KpiCard
          label="Canceladas e denegadas"
          value={totais.naoAutorizadas}
          loading={isLoading}
          rodape={`${totais.autorizadas} autorizadas`}
        />
        <KpiCard
          label="Clientes com 1 nota"
          value={totais.umaNota}
          loading={isLoading}
          rodape="entram no relatório também"
        />
      </div>

      {!error && !isLoading && porPessoa.length ? (
        <Card className="rounded-lg border-border shadow-card">
          <CardContent className="space-y-4 pt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold text-foreground">Notas por pessoa</h2>
              {semPessoa ? (
                <p className="text-xs text-muted-foreground">
                  {semPessoa} {semPessoa === 1 ? "nota foi lançada" : "notas foram lançadas"} antes de
                  existir o campo “Emitida por” e {semPessoa === 1 ? "aparece" : "aparecem"} como “
                  {NAO_INFORMADO}”.
                </p>
              ) : null}
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Emitida por</TableHead>
                    <TableHead className="text-right">Notas</TableHead>
                    <TableHead className="w-[30%]">
                      <span className="sr-only">Parte do total</span>
                    </TableHead>
                    <TableHead className="text-right">Autorizadas</TableHead>
                    <TableHead className="text-right">Canceladas e denegadas</TableHead>
                    <TableHead className="text-right">Comércio</TableHead>
                    <TableHead className="text-right">Serviço</TableHead>
                    <TableHead className="text-right">Rural</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {porPessoa.map((p) => {
                    const parte = totais.notas ? Math.round((p.total / totais.notas) * 100) : 0;
                    return (
                      <TableRow key={p.chave || "sem-pessoa"}>
                        <TableCell
                          className={cn(
                            "font-medium",
                            p.chave ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {p.nome}
                        </TableCell>
                        <TableCell className="nums text-right font-semibold">{p.total}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-secondary">
                              <div
                                className={cn("h-full rounded-full", p.chave ? "bg-primary" : "bg-muted-foreground/40")}
                                style={{ width: `${parte}%` }}
                              />
                            </div>
                            <span className="nums w-10 text-right text-xs text-muted-foreground">{parte}%</span>
                          </div>
                        </TableCell>
                        <TableCell className="nums text-right">{p.autorizadas}</TableCell>
                        <TableCell className="nums text-right text-muted-foreground">{p.naoAutorizadas}</TableCell>
                        <TableCell className="nums text-right text-muted-foreground">{p.comercio || "—"}</TableCell>
                        <TableCell className="nums text-right text-muted-foreground">{p.servico || "—"}</TableCell>
                        <TableCell className="nums text-right text-muted-foreground">{p.rural || "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {porOrigem.length ? (
              <div className="border-t border-border pt-4">
                <h3 className="mb-2 text-sm font-medium text-foreground">Pedido veio por</h3>
                <ul className="flex flex-wrap gap-2">
                  {porOrigem.map((o) => (
                    <li
                      key={o.chave || "sem-origem"}
                      className={cn(
                        "inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm",
                        o.chave ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {o.nome}
                      <span className="nums font-semibold">{o.total}</span>
                      <span className="nums text-xs text-muted-foreground">
                        {totais.notas ? Math.round((o.total / totais.notas) * 100) : 0}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card className="rounded-lg border-border shadow-card">
        <CardContent className="pt-6">
          {error ? (
            <EmptyState
              title="Não foi possível carregar as notas"
              description={mensagemDeErro(error as { code?: string; message?: string })}
            />
          ) : isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : vazio ? (
            <EmptyState
              icon={Users}
              title="Nenhuma nota neste filtro"
              description="Mude o período ou marque outros tipos de emissão."
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cliente</TableHead>
                    <TableHead className="text-right">Notas</TableHead>
                    <TableHead className="text-right">Autorizadas</TableHead>
                    <TableHead className="text-right">Canceladas</TableHead>
                    <TableHead className="text-right">Denegadas</TableHead>
                    <TableHead className="text-right">Comércio</TableHead>
                    <TableHead className="text-right">Serviço</TableHead>
                    <TableHead className="text-right">Rural</TableHead>
                    <TableHead>Primeira</TableHead>
                    <TableHead>Última</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {clientes.map((c) => (
                    <TableRow key={c.chave}>
                      <TableCell>
                        <div className="font-medium text-foreground">{c.nome}</div>
                        {c.tipoCliente === "Esporádico" ? (
                          <div className="text-xs text-muted-foreground">Esporádico</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="nums text-right font-semibold">{c.notas.length}</TableCell>
                      <TableCell className="nums text-right">{c.autorizadas}</TableCell>
                      <TableCell className={cn("nums text-right", c.canceladas ? "text-destructive" : "text-muted-foreground")}>
                        {c.canceladas}
                      </TableCell>
                      <TableCell className={cn("nums text-right", c.denegadas ? "text-warning" : "text-muted-foreground")}>
                        {c.denegadas}
                      </TableCell>
                      <TableCell className="nums text-right text-muted-foreground">{c.comercio || "—"}</TableCell>
                      <TableCell className="nums text-right text-muted-foreground">{c.servico || "—"}</TableCell>
                      <TableCell className="nums text-right text-muted-foreground">{c.rural || "—"}</TableCell>
                      <TableCell className="nums">{dataBr(c.primeira)}</TableCell>
                      <TableCell className="nums">{dataBr(c.ultima)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
