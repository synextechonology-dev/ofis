import { format, parseISO } from "date-fns";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

import type { StatusNota, TipoEmissao } from "@/lib/supabase";

/** Mesmo dado que a aba "Notas por cliente" mostra na tela. */
export type ClienteDoRelatorio = {
  nome: string;
  tipoCliente: "Base" | "Esporádico";
  notas: { numero: string; data: string; tipo: TipoEmissao; status: StatusNota }[];
  autorizadas: number;
  canceladas: number;
  denegadas: number;
  comercio: number;
  servico: number;
  rural: number;
  primeira: string;
  ultima: string;
};

export type OpcoesPdfNotas = {
  clientes: ClienteDoRelatorio[];
  periodo: string; // "01/11/2026 a 30/11/2026"
  tipos: string; // "Comércio, Serviço, Rural"
  /** Inclui, depois do resumo, a lista de todas as notas de cada cliente. */
  detalhado: boolean;
  escritorio?: { nome: string; cor_marca?: string } | null;
};

const TEXTO: [number, number, number] = [24, 24, 27];
const CINZA: [number, number, number] = [95, 95, 104];
const LINHA: [number, number, number] = [226, 223, 216];
const FUNDO: [number, number, number] = [239, 237, 232];

/** As fontes padrão do jsPDF não têm todos os acentos (mesma regra dos outros PDFs do Ofis). */
const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "");
const dataBr = (iso: string) => (iso ? format(parseISO(iso), "dd/MM/yyyy") : "");
const TIPO: Record<TipoEmissao, string> = { comercio: "Comercio", servico: "Servico", rural: "Rural" };
const STATUS: Record<StatusNota, string> = { autorizada: "Autorizada", cancelada: "Cancelada", denegada: "Denegada" };

function corRgb(hex: string | undefined): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return [37, 99, 235]; // #2563EB, azul do Ofis
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function iniciais(nome: string) {
  const p = nome.split(/\s+/).filter((w) => w.length > 2);
  return ((p[0]?.[0] ?? "O") + (p[1]?.[0] ?? "F")).toUpperCase();
}

export function gerarPdfNotasPorCliente({ clientes, periodo, tipos, detalhado, escritorio }: OpcoesPdfNotas) {
  const doc = new jsPDF({ orientation: "landscape" });
  const largura = doc.internal.pageSize.getWidth();
  const altura = doc.internal.pageSize.getHeight();
  const cor = corRgb(escritorio?.cor_marca);
  const nomeEscritorio = escritorio?.nome?.trim() || "Ofis";
  const ultimaY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  const total = clientes.reduce((s, c) => s + c.notas.length, 0);
  const autorizadas = clientes.reduce((s, c) => s + c.autorizadas, 0);
  const naoAut = clientes.reduce((s, c) => s + c.canceladas + c.denegadas, 0);
  const umaNota = clientes.filter((c) => c.notas.length === 1).length;

  // Cabeçalho
  doc.setFillColor(...cor);
  doc.roundedRect(14, 12, 12, 12, 2, 2, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text(iniciais(nomeEscritorio), 20, 19.5, { align: "center" });
  doc.setTextColor(...TEXTO);
  doc.setFontSize(12);
  doc.text(semAcento(nomeEscritorio), 30, 17);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...CINZA);
  doc.text(semAcento(`Notas emitidas por cliente · ${periodo}`), 30, 22.5);
  doc.text(`Emitido em ${format(new Date(), "dd/MM/yyyy 'as' HH:mm")}`, largura - 14, 22.5, { align: "right" });
  doc.setDrawColor(...cor);
  doc.setLineWidth(0.6);
  doc.line(14, 28, largura - 14, 28);

  // Resumo do período
  autoTable(doc, {
    startY: 33,
    head: [["Clientes com nota", "Notas emitidas", "Autorizadas", "Canceladas e denegadas", "Clientes com 1 nota", "Tipos de emissao"]],
    body: [[String(clientes.length), String(total), String(autorizadas), String(naoAut), String(umaNota), semAcento(tipos)]],
    theme: "grid",
    headStyles: { fillColor: FUNDO, textColor: CINZA, fontStyle: "normal", fontSize: 8 },
    bodyStyles: { fontSize: 12, fontStyle: "bold", textColor: TEXTO },
    columnStyles: { 5: { fontSize: 9, fontStyle: "normal" } },
    styles: { lineColor: LINHA },
    margin: { left: 14, right: 14 },
  });

  // Tabela por cliente
  autoTable(doc, {
    startY: ultimaY() + 8,
    head: [["Cliente", "Tipo", "Notas", "Aut.", "Canc.", "Deneg.", "Comercio", "Servico", "Rural", "Primeira", "Ultima"]],
    body: clientes.map((c) => [
      semAcento(c.nome),
      c.tipoCliente === "Base" ? "Base" : "Esporadico",
      String(c.notas.length),
      String(c.autorizadas),
      String(c.canceladas || "—"),
      String(c.denegadas || "—"),
      String(c.comercio || "—"),
      String(c.servico || "—"),
      String(c.rural || "—"),
      dataBr(c.primeira),
      dataBr(c.ultima),
    ]),
    foot: [[`TOTAL (${clientes.length} clientes)`, "", String(total), String(autorizadas),
      String(clientes.reduce((s, c) => s + c.canceladas, 0)), String(clientes.reduce((s, c) => s + c.denegadas, 0)),
      String(clientes.reduce((s, c) => s + c.comercio, 0)), String(clientes.reduce((s, c) => s + c.servico, 0)),
      String(clientes.reduce((s, c) => s + c.rural, 0)), "", ""]],
    showFoot: "lastPage",
    theme: "striped",
    headStyles: { fillColor: cor, textColor: [255, 255, 255], fontSize: 8.5 },
    footStyles: { fillColor: FUNDO, textColor: TEXTO, fontStyle: "bold", fontSize: 9 },
    bodyStyles: { fontSize: 8.5, textColor: TEXTO },
    alternateRowStyles: { fillColor: [248, 247, 244] },
    columnStyles: {
      0: { cellWidth: 92 },
      2: { halign: "right", fontStyle: "bold" },
      3: { halign: "right" },
      4: { halign: "right" },
      5: { halign: "right" },
      6: { halign: "right" },
      7: { halign: "right" },
      8: { halign: "right" },
    },
    margin: { left: 14, right: 14 },
  });

  // Detalhamento: todas as notas, agrupadas por cliente
  if (detalhado) {
    doc.addPage();
    doc.setTextColor(...cor);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.text("DETALHAMENTO POR NOTA", 14, 18);
    let y = 22;
    for (const c of clientes) {
      if (y > altura - 40) {
        doc.addPage();
        y = 18;
      }
      doc.setTextColor(...TEXTO);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.text(semAcento(c.nome), 14, y + 4);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(...CINZA);
      doc.text(`${c.notas.length} ${c.notas.length === 1 ? "nota" : "notas"}`, largura - 14, y + 4, { align: "right" });
      const notas = [...c.notas].sort(
        (a, b) => a.data.localeCompare(b.data) || a.numero.localeCompare(b.numero, "pt-BR", { numeric: true }),
      );
      autoTable(doc, {
        startY: y + 6,
        head: [["No NF", "Emissao", "Tipo de emissao", "Status"]],
        body: notas.map((n) => [semAcento(n.numero), dataBr(n.data), TIPO[n.tipo], STATUS[n.status]]),
        theme: "plain",
        headStyles: { textColor: CINZA, fontStyle: "normal", fontSize: 8 },
        bodyStyles: { fontSize: 8.5, textColor: TEXTO },
        columnStyles: { 0: { font: "courier", cellWidth: 40 }, 1: { cellWidth: 35 }, 2: { cellWidth: 45 } },
        styles: { lineColor: LINHA, lineWidth: { bottom: 0.2 }, cellPadding: 1.2 },
        margin: { left: 14, right: 14 },
      });
      y = ultimaY() + 5;
    }
  }

  // Rodapé com paginação
  const paginas = doc.getNumberOfPages();
  for (let i = 1; i <= paginas; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...CINZA);
    doc.text(
      semAcento(`${nomeEscritorio} · notas por cliente · ${periodo} · gerado pelo Ofis`),
      14,
      altura - 7,
    );
    doc.text(`pagina ${i} de ${paginas}`, largura - 14, altura - 7, { align: "right" });
  }

  return doc;
}
