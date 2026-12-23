import React, { useState, useEffect, useMemo } from 'react';
import { FileData, LogEntry, ProcessingStatus } from '../types';
import { TRANSLATIONS, Language } from '../utils/translations';
import { readExcelFile, getSheetData, saveWorkbook, writeWorkbookBuffer } from '../services/excelService';
import { downloadBytes, XLSX_MIME, ZIP_MIME } from '../services/download';
import { aiService } from '../services/aiServiceFactory';
import { MAX_EXTRACTION_TEXT } from '../services/geminiService';
import { readWorkbookBytes } from '../services/workbookBytes';
import { textInputKind, workbookToText, extractDocxText } from '../utils/ocrTextInput';
import { collectHeaders, applyPriceRanges } from '../utils/ocrPostProcess';
import { friendlyAiError } from '../utils/aiErrors';
import {
  autoMap, refreshMapping, mapRowsToTemplate, cleanTemplateHeaders, isCsvFile, parseCsvTemplate,
  isRewaaTemplate, isVariableRow, stripForSimple, stripForVariable, matchesTemplate,
} from '../utils/templateMapping';
import {
  prepareRewaaBatch, fillRandomSkus, resolveDuplicateNames, buildRewaaExport, sheetsToWorkbook,
  buildBundle, exportBaseName, autoExportDecision, handoffSheets, productCount, type SourceInfo, type Row,
} from '../utils/ocrRewaaExport';
import JSZip from 'jszip';
import {
  isBridgeMode, isOwnMessage, isBridgeLoad, bridgeFileToFile, bytesToBase64, postToUserscript, MSG,
} from '../utils/zohoBridge';
import {
  reviewRows, parseSecondRead, missingItemRow, SECOND_READ_PROMPT,
  type ReviewFlag, type MissingItem, type SecondReadItem,
} from '../utils/ocrReview';
import ProgressBar from './ProgressBar';
import { 
  ScanText, UploadCloud, FileText, Zap, TableProperties, Edit3, 
  Trash2, Download, ArrowRight, Settings, Plus, CheckCircle, Send,
  LayoutTemplate, Split, Filter, Search, X, ChevronDown, ChevronUp,
  Maximize2, Minimize2, Eye, GripVertical, Clipboard, FileInput, Map as MapIcon, Info, ShieldCheck
} from 'lucide-react';
import * as XLSX from 'xlsx';

interface Props {
  addLog: (msg: string, type?: LogEntry['type']) => void;
  onReset: () => void;
  language?: Language;
  /**
   * "Send to Auto Import" (approved prototype; the design files are not part of this repo): the
   * Rewaa sheets of this run, read back as a loaded file, and its product count.
   */
  onSendToImport?: (data: FileData, products: number) => void;
  /** False when no Gemini key is saved here (the extension keeps its own). */
  hasKey?: boolean;
  /** Opens the key dialog. */
  onAddKey?: () => void;
}

interface MediaFile {
  id: string;
  file: File;
  previewUrl: string;
  base64Data: string;
  mimeType: string;
  status: ProcessingStatus;
  rotation: number;
  /**
   * Spreadsheet or Word input, already converted to text. Present => the file is
   * sent through the SAME structured-extraction call as the tab's text mode;
   * absent => it is an image or PDF sent as media.
   */
  text?: string;
}

/**
 * One finished OCR → Rewaa run: what the Download Excel / Download ZIP buttons
 * rebuild from. `completedAt` fixes the file name and audit timestamp, so a
 * manual download is the same file as the automatic one. `inputs` are the
 * user's own File objects (or the pasted text) — references, not copies.
 */
interface RewaaRun {
  completedAt: Date;
  sources: SourceInfo[];
  inputs: { name: string; data: Blob | string }[];
  failed: number;
  outcome: 'downloaded' | 'held' | 'build-failed';
  fileName: string;
  notIdentical: number;
  error?: string;
}

/**
 * A stable React key per row OBJECT. The table and the review list are filtered
 * and shrink as flags are fixed, so a position is not an identity; two rows can
 * also be identical in content, so a content key would collide.
 */
const rowIds = new WeakMap<object, number>();
let nextRowId = 0;
const rowKey = (row: object): number => {
  let id = rowIds.get(row);
  if (id === undefined) { id = ++nextRowId; rowIds.set(row, id); }
  return id;
};

/** The label a pasted-text run carries, in the workbook and inside the ZIP. */
const PASTED_TEXT = 'pasted-text.txt';

const OcrTab: React.FC<Props> = ({ addLog, onReset, language = 'en', onSendToImport, hasKey = true, onAddKey }) => {
  const t = TRANSLATIONS[language];
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [templates, setTemplates] = useState<{id: string, label: string, icon: any, prompt: string, schema: any[]}[]>([]);
  
  // Config State
  const [inputType, setInputType] = useState<'file' | 'text'>('file');
  const [textInput, setTextInput] = useState<string>("");
  
  const [activeTemplate, setActiveTemplate] = useState<string>('free');
  const [useSchema, setUseSchema] = useState<boolean>(false);
  const [instruction, setInstruction] = useState<string>("");
  const [schemaFields, setSchemaFields] = useState<{name: string, desc: string}[]>([
     {name: 'Product SKU', desc: 'Item Code/SKU if Simple. Leave empty if variable'},
     {name: 'Variant SKU', desc: 'Item Code/SKU if Variable. Leave empty if simple'},
     {name: 'Product Name', desc: 'Name (Bilingual)'},
     {name: 'Category', desc: 'Product category or classification'},
     {name: 'Description', desc: 'Details (Bilingual)'},
     {name: 'Retail Price', desc: 'Price value'},
     {name: 'Enable stock management', desc: 'yes/no (Default no)'},
     {name: 'Option 1', desc: 'Category of variant 1 (e.g. Size, Flavor)'},
     {name: 'Option 1 Value', desc: 'Specific Option 1 (e.g. Small, Spicy)'},
     {name: 'Option 2', desc: 'Category of variant 2 (e.g. Color)'},
     {name: 'Option 2 Value', desc: 'Specific Option 2 (e.g. Red)'},
     {name: 'Option 3', desc: 'Category of variant 3 (e.g. Material)'},
     {name: 'Option 3 Value', desc: 'Specific Option 3 (e.g. Cotton)'},
     {name: 'Type', desc: 'Simple or Variable'}
  ]);

  // Options (Hidden from UI, enabled by default)
  const [autoBilingual, setAutoBilingual] = useState<boolean>(true);
  const [extractSizes, setExtractSizes] = useState<boolean>(true);
  const [generateRandomSkus, setGenerateRandomSkus] = useState<boolean>(true);
  
  const [status, setStatus] = useState<ProcessingStatus>(ProcessingStatus.IDLE);
  const [progress, setProgress] = useState(0);

  const [masterData, setMasterData] = useState<any[]>([]);
  const [rawHeaders, setRawHeaders] = useState<string[]>([]); // Headers from extraction
  
  // UI State
  const [showConfig, setShowConfig] = useState(true);
  const [showSplitView, setShowSplitView] = useState(false);
  const [activeRow, setActiveRow] = useState<Row | null>(null);

  // --- MAPPING STATE (DUAL) ---
  const [mappingTab, setMappingTab] = useState<'simple' | 'variable'>('simple');
  
  // Simple Template State
  const [simpleTemplateFile, setSimpleTemplateFile] = useState<File | null>(null);
  const [simpleHeaders, setSimpleHeaders] = useState<string[]>([]);
  const [simpleMapping, setSimpleMapping] = useState<Record<string, string>>({});

  // Variable Template State
  const [varTemplateFile, setVarTemplateFile] = useState<File | null>(null);
  const [varHeaders, setVarHeaders] = useState<string[]>([]);
  const [varMapping, setVarMapping] = useState<Record<string, string>>({});

  // --- SORT & FILTER STATE ---
  const [sortConfig, setSortConfig] = useState<{ key: string, direction: 'asc' | 'desc' } | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  
  // --- RESULT TABS STATE ---
  const [resultTab, setResultTab] = useState<'all' | 'simple' | 'variable'>('all');

  // --- OCR → REWAA ---
  // Product extraction (Free Form / Restaurant Menu, no custom schema) is the
  // OCR → Rewaa workflow: six-sheet Rewaa workbook, automatic download on a
  // clean run, ZIP bundle. Invoice, receipt and custom-schema extractions are
  // not product catalogues and keep the plain export and the Export button.
  const isRewaaWorkflow = !useSchema && (activeTemplate === 'free' || activeTemplate === 'menu');
  const [rewaaRun, setRewaaRun] = useState<RewaaRun | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);

  // Zoho bridge: the Account Setup userscript sends a task's files here and takes the Rewaa workbook back.
  const [bridgeTask, setBridgeTask] = useState<{ id: string; name?: string } | null>(null);
  const [bridgeSent, setBridgeSent] = useState<string | null>(null);
  // Opened from Zoho: extract as soon as the files are in (Restaurant Menu), no click needed.
  const [autoStart, setAutoStart] = useState(false);

  // --- REVIEW (utils/ocrReview.ts) ---
  // A second, simpler reading of every image/PDF; the review is recomputed from
  // the table whenever it changes, so a fix clears its flag by itself.
  const [doubleCheck, setDoubleCheck] = useState(true);
  const [secondReads, setSecondReads] = useState<Record<string, SecondReadItem[]>>({});
  const [reviewReady, setReviewReady] = useState(false);
  // Files whose second reading could not run. Their rows were NOT price-checked,
  // so the review holds the automatic send for a person while any are listed.
  const [uncheckedFiles, setUncheckedFiles] = useState<string[]>([]);
  const crossChecked = uncheckedFiles.length === 0;
  const [dismissedRows, setDismissedRows] = useState<Set<Row>>(() => new Set());
  const [dismissedMissing, setDismissedMissing] = useState<Set<string>>(() => new Set());
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const review = useMemo(() => {
      if (!reviewReady) return { flags: [] as ReviewFlag[], missing: [] as MissingItem[], byRow: new Map<Row, ReviewFlag[]>(), errors: 0, warns: 0, open: 0 };
      const r = reviewRows(masterData, secondReads);
      const flags = r.flags.filter((f) => !dismissedRows.has(f.row));
      const missing = r.missing.filter((m) => !dismissedMissing.has(m.key));
      const byRow = new Map<Row, ReviewFlag[]>();
      for (const f of flags) byRow.set(f.row, [...(byRow.get(f.row) ?? []), f]);
      let errors = 0, warns = 0;
      byRow.forEach((fs) => { if (fs.some((f) => f.level === 'error')) errors++; else warns++; });
      warns += missing.length;
      return { flags, missing, byRow, errors, warns, open: errors + warns };
  }, [reviewReady, masterData, secondReads, dismissedRows, dismissedMissing]);
  /** "Send to Auto Import" opens only on a finished, reviewed run with nothing left open. */
  const canHandoff = status === ProcessingStatus.COMPLETED && reviewReady && review.open === 0 && masterData.length > 0;

  const replaceRow = (row: Row, next: Row | null) =>
      setMasterData((prev) => next ? prev.map((r) => (r === row ? next : r)) : prev.filter((r) => r !== row));
  const setRowPrice = (row: Row, price: number) => replaceRow(row, { ...row, 'Retail Price': price });
  const dismissRow = (row: Row) => setDismissedRows((prev) => new Set(prev).add(row));
  const addMissing = (item: MissingItem) => setMasterData((prev) => {
      const row = missingItemRow(item);
      if (!generateRandomSkus) return [...prev, row];
      const used = new Set<string>();
      for (const r of prev) for (const k of ['Product SKU', 'Variant SKU']) if (String(r[k] ?? '').trim()) used.add(String(r[k]).trim());
      return [...prev, ...fillRandomSkus([row], used)];
  });

  useEffect(() => {
    if (!isBridgeMode()) return;
    const seen = new Set<string>(); // the userscript re-sends until it gets "loaded" – take each task once
    const undecodable = new Set<string>(); // report a corrupt load once, not on every resend
    const onMessage = (e: MessageEvent) => {
      if (!isOwnMessage(e) || !isBridgeLoad(e.data)) return;
      const load = e.data;
      if (seen.has(load.taskId)) { postToUserscript({ type: MSG.loaded, taskId: load.taskId }); return; }
      // Decode BEFORE acknowledging: a corrupt file must not stop the userscript's
      // retries and leave an empty tab with nothing in the log.
      let incoming: File[];
      try {
        incoming = load.files.map(bridgeFileToFile);
      } catch (err: unknown) {
        if (undecodable.has(load.taskId)) return;
        undecodable.add(load.taskId);
        addLog(`Zoho task ${load.taskName || load.taskId}: a file could not be decoded (${err instanceof Error ? err.message : String(err)}). Run OCR again from Account Setup.`, 'error');
        return;
      }
      postToUserscript({ type: MSG.loaded, taskId: load.taskId });
      seen.add(load.taskId);
      setBridgeTask({ id: load.taskId, name: load.taskName });
      setBridgeSent(null);
      addLog(`Zoho task ${load.taskName || load.taskId}: received ${load.files.length} file(s) from Account Setup — extracting as a Restaurant Menu.`, 'info');
      setActiveTemplate('menu');
      setUseSchema(false);
      void addFiles(incoming).then(() => setAutoStart(true));
    };
    window.addEventListener('message', onMessage);
    postToUserscript({ type: MSG.ready });
    return () => window.removeEventListener('message', onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-once listener: re-subscribing would re-post MSG.ready and reset the per-task de-dupe
  }, []);

  // Initialize Templates
  useEffect(() => {
    setTemplates([
      { id: 'free', label: t.ocr.labels.free, icon: Edit3, prompt: '', schema: [] },
      { id: 'invoice', label: t.ocr.labels.invoice, icon: FileText, prompt: 'Extract invoice items, qty, price, and total.', schema: [] },
      { id: 'menu', label: t.ocr.labels.menu, icon: Zap, prompt: 'Extract menu items. If items have choices (Spicy/Regular), split them into separate rows with Option 1 and Option 1 Value. Use Option 2/Option 2 Value for additional options.', schema: [] },
      { id: 'receipt', label: t.ocr.labels.receipt, icon: TableProperties, prompt: 'Extract purchased items and prices from receipt.', schema: [] },
    ]);
  }, [language, t]);

  useEffect(() => {
    return () => {
      files.forEach(f => URL.revokeObjectURL(f.previewUrl));
    };
  }, []);

  // --- MAPPING HELPERS ---
  const handleTemplateUpload = async (e: React.ChangeEvent<HTMLInputElement>, type: 'simple' | 'variable') => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        let rows: unknown[][];
        if (isCsvFile(file.name, file.type)) {
            // Decode as UTF-8 before parsing. readExcelFile would pass raw bytes and
            // SheetJS would read a BOM-less UTF-8 CSV as Latin-1, turning Arabic
            // headers into mojibake that matches nothing (TD-050).
            rows = parseCsvTemplate(XLSX, await file.text());
        } else {
            const data = await readExcelFile(file);
            rows = getSheetData(data.workbook, data.sheets[0], false);
        }

        if (rows.length > 0) {
           // Row 1 only. Row 2 of a Rewaa template is a spec row ("Text | required")
           // and must never be treated as headers or data (D7).
           const headers = cleanTemplateHeaders(rows[0]);

           // Shared resolver: case-insensitive, then synonyms (`Regular price` →
           // `Retail Price`). Unmatched headers are left ABSENT so the effect below
           // can still fill them once an extraction produces headers.
           const initialMapping = autoMap(headers, rawHeaders);

           if (type === 'simple') {
               setSimpleTemplateFile(file);
               setSimpleHeaders(headers);
               setSimpleMapping(initialMapping);
               addLog(`Loaded Simple Template: ${file.name}`, 'success');
           } else {
               setVarTemplateFile(file);
               setVarHeaders(headers);
               setVarMapping(initialMapping);
               addLog(`Loaded Variable Template: ${file.name}`, 'success');
           }
        }
      } catch (err: any) {
        addLog(`Template Error: ${err.message}`, 'error');
      }
    }
  };

  const clearTemplate = (type: 'simple' | 'variable') => {
      if (type === 'simple') {
          setSimpleTemplateFile(null);
          setSimpleHeaders([]);
          setSimpleMapping({});
      } else {
          setVarTemplateFile(null);
          setVarHeaders([]);
          setVarMapping({});
      }
  };

  const updateMapping = (type: 'simple' | 'variable', templateHeader: string, extractedHeader: string) => {
      if (type === 'simple') {
          setSimpleMapping(prev => ({...prev, [templateHeader]: extractedHeader}));
      } else {
          setVarMapping(prev => ({...prev, [templateHeader]: extractedHeader}));
      }
  };

  // Re-map whenever an extraction produces headers. Covers two cases the
  // upload-time auto-map missed: a template loaded BEFORE extraction (nothing to
  // match yet), and a SECOND extraction whose column names differ from the
  // first (a stale mapping would otherwise export blanks). Keeps an explicit
  // "-- Ignore --" and any mapping whose column still exists. See refreshMapping.
  useEffect(() => {
      if (rawHeaders.length === 0) return;
      if (simpleHeaders.length > 0) setSimpleMapping(prev => refreshMapping(simpleHeaders, rawHeaders, prev));
      if (varHeaders.length > 0) setVarMapping(prev => refreshMapping(varHeaders, rawHeaders, prev));
  }, [rawHeaders, simpleHeaders, varHeaders]);

  // --- SORT & FILTER HELPERS ---
  const handleSort = (key: string) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const handleFilterChange = (key: string, value: string) => {
    setFilters(prev => ({ ...prev, [key]: value }));
  };

  const processedData = useMemo(() => {
    let data = [...masterData];

    // 0. Result Tab Filter (Simple/Variable/All)
    if (resultTab === 'simple') {
        data = data.filter(r => {
            const typeVal = String(r['Type'] || r['type'] || '').toLowerCase();
            return typeVal.includes('simple') || (!typeVal.includes('variable') && !typeVal.includes('var'));
        });
    } else if (resultTab === 'variable') {
        data = data.filter(r => {
            const typeVal = String(r['Type'] || r['type'] || '').toLowerCase();
            return typeVal.includes('variable') || typeVal.includes('var');
        });
    }

    // 1. Column Filter
    Object.keys(filters).forEach(key => {
      const filterVal = filters[key].toLowerCase();
      if (filterVal) {
        data = data.filter(row => String(row[key] || '').toLowerCase().includes(filterVal));
      }
    });

    // 2. Sort
    if (sortConfig) {
      data.sort((a, b) => {
        const valA = a[sortConfig.key];
        const valB = b[sortConfig.key];
        
        const numA = parseFloat(valA);
        const numB = parseFloat(valB);
        const isNum = !isNaN(numA) && !isNaN(numB) && typeof valA !== 'string'; // Rough check

        if (isNum) {
           return sortConfig.direction === 'asc' ? numA - numB : numB - numA;
        } else {
           const strA = String(valA || "").toLowerCase();
           const strB = String(valB || "").toLowerCase();
           return sortConfig.direction === 'asc' ? strA.localeCompare(strB) : strB.localeCompare(strA);
        }
      });
    }

    return data;
  }, [masterData, filters, sortConfig, resultTab]);


  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) await addFiles(Array.from(e.target.files));
  };

  // Shared by the file picker and the Zoho bridge (files sent by the Account Setup userscript).
  const addFiles = async (uploadedFiles: File[]) => {
    {
      const newFiles: MediaFile[] = [];
      for (const file of uploadedFiles) {
         const kind = textInputKind(file.name);
         if (kind === 'legacy-doc') {
             // A binary OLE format with no text layer this app can read. Sending it
             // as "media" would hand the model an unreadable blob.
             addLog(`${file.name}: legacy Word .doc files cannot be read. Save it as .docx and upload again.`, 'error');
             continue;
         }

         // Spreadsheets and Word documents are converted to TEXT here, then take
         // the same extraction path as the tab's text mode — no second pipeline.
         let text: string | undefined;
         if (kind) {
             try {
                 const bytes = new Uint8Array(await file.arrayBuffer());
                 text = kind === 'spreadsheet'
                     ? workbookToText(XLSX, readWorkbookBytes(bytes, file.name)) // TD-050 decoding
                     : await extractDocxText(bytes);
             } catch (err: unknown) {
                 addLog(`${file.name}: ${err instanceof Error ? err.message : String(err)}`, 'error');
                 continue;
             }
             if (!text.trim()) {
                 addLog(`${file.name}: no text found to extract.`, 'warning');
                 continue;
             }
             if (text.length > MAX_EXTRACTION_TEXT) {
                 // The extraction call cuts its input at this length, silently.
                 addLog(`${file.name}: ${text.length.toLocaleString()} characters — only the first ${MAX_EXTRACTION_TEXT.toLocaleString()} will be read. Split the file to extract the rest.`, 'warning');
             }
         }

         const base64Data = kind ? '' : await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = (ev) => {
               const res = ev.target?.result as string;
               resolve(res.split(',')[1]); 
            };
            reader.readAsDataURL(file);
         });

         newFiles.push({
           id: Math.random().toString(36).substr(2, 9),
           file,
           previewUrl: kind ? '' : URL.createObjectURL(file),
           base64Data,
           mimeType: file.type,
           status: ProcessingStatus.IDLE,
           rotation: 0,
           text,
         });
      }
      setFiles(prev => [...prev, ...newFiles]);
      addLog(`${t.common.processing} ${uploadedFiles.length} files...`, 'info');
    }
  };

  const removeFile = (id: string) => {
    setFiles(prev => prev.filter(f => f.id !== id));
  };

  const constructPrompt = () => {
    // 1. Detect keywords in instruction to enable hidden features
    const instrLower = instruction.toLowerCase();
    // Default to true now as requested, but also keep keyword check just in case
    const enableTranslate = autoBilingual || instrLower.includes("translate");
    const enableSplit = extractSizes || instrLower.includes("split") || instrLower.includes("variant");

    if (useSchema) {
      const schemaDesc = schemaFields.map(f => `${f.name}: ${f.desc}`).join(', ');
      return `Extract data strictly following this schema structure: [${schemaDesc}]. ${instruction}`;
    }
    
    const selectedTmpl = templates.find(t => t.id === activeTemplate);
    let prompt = selectedTmpl?.prompt || "Extract data into a table.";
    
    // Add User Instructions
    if (instruction) prompt += `\n\nUser Notes: ${instruction}`;
    
    // Feature Injections
    if (enableTranslate && isRewaaWorkflow) prompt += " Translate ALL text fields (Product Name, Category, Description, Option 1, Option 1 Value, Option 2, Option 2 Value, Option 3, Option 3 Value) into BOTH English and Arabic, written as 'English | Arabic' — English FIRST, then ' | ', then Arabic (e.g. 'Red Tea | شاي أحمر'). If a field is already bilingual, keep both parts with English first.";
    else if (enableTranslate) prompt += " Translate ALL text fields (Product Name, Description, Option 1 Value, Option 2 Value, Option 3 Value): Arabic->English (concat using ' | ') or English->Arabic (concat using ' | '). If already bilingual, keep as is.";
    if (enableSplit) prompt += " DETECT VARIANTS: If an item has options (Size, Flavor, Type) like 'Spicy/Regular' or 'Small/Large', YOU MUST split it into separate rows. **CRITICAL: A price RANGE like '20 - 30' is NOT two variants. Keep it as ONE row and copy the range text exactly as written into 'Retail Price' (e.g. '20 - 30'). Never split a range into one row per price and never invent size names for it.** For real variants, set Type='Variable' and fill Option 1/Option 1 Value. If there are multiple variant dimensions (e.g. Size AND Color), use Option 2/Option 2 Value for the additional variants.";
    
    // Enhanced Prompt for SKU, Stock, and Category
    prompt += " MANDATORY COLUMNS: 1. 'Product SKU' (if Simple) or 'Variant SKU' (if Variable): Extract code/ID if visible, otherwise leave empty. 2. 'Category': Extract category. 3. 'Enable stock management': 'yes' or 'no' (default 'no'). 4. 'Type': 'Simple' or 'Variable'.";

    return prompt;
  };

  const logPriceRanges = ({ ranges, mergedAway }: { ranges: number; mergedAway: number }) => {
      if (ranges > 0) addLog(`${ranges} price range(s) kept as one row each: Price set to 0, range written to Description.`, 'info');
      if (mergedAway > 0) addLog(`${mergedAway} duplicate variant row(s) from a split price range merged back.`, 'info');
  };

  const handleProcess = async () => {
      if (inputType === 'file' && files.length === 0) return;
      if (inputType === 'text' && !textInput.trim()) return;

      setStatus(ProcessingStatus.PROCESSING);
      setProgress(0);
      setMasterData([]);
      setRawHeaders([]);
      setRewaaRun(null);
      setZipError(null);
      setHandoffError(null);
      setSecondReads({});
      setReviewReady(false);
      setUncheckedFiles([]);
      setDismissedRows(new Set());
      setDismissedMissing(new Set());
      setFlaggedOnly(false);
      setBridgeSent(null);
      addLog(t.common.processing, 'info');

      const fullPrompt = constructPrompt();
      // Fixed for the whole run, whatever the user clicks while it works.
      const rewaa = isRewaaWorkflow;
      const enableRandomSku = generateRandomSkus || instruction.toLowerCase().includes("random sku") || instruction.toLowerCase().includes("generate sku");
      const usedSkus = new Set<string>(); // SKUs unique across every file of the run
      const sources: SourceInfo[] = [];
      let failed = 0;
      const inputs: RewaaRun['inputs'] = inputType === 'text'
          ? [{ name: PASTED_TEXT, data: textInput }]
          : files.map((f) => ({ name: f.file.name, data: f.file }));

      // The model's answer for one input → rows. Rewaa runs take the pipeline in
      // utils/ocrRewaaExport.ts (the one the regression test runs); other
      // extractions keep the price-range rule and random SKUs only.
      const processBatch = (answer: unknown[], sourceName: string): any[] => {
          if (rewaa) {
              const b = prepareRewaaBatch(answer, { sourceFile: sourceName, usedSkus, randomSkus: enableRandomSku });
              logPriceRanges(b);
              if (b.sizePairs > 0) addLog(`${b.sizePairs} product(s) listed twice at two prices became Small / Large size variants.`, 'info');
              if (b.sizeGroupsSkipped > 0) addLog(`${b.sizeGroupsSkipped} product(s) appear three or more times at different prices and were left as separate rows. Name their sizes to make them variants.`, 'warning');
              return b.rows;
          }
          const ranged = applyPriceRanges(answer.filter((r): r is Row => !!r && typeof r === 'object'));
          logPriceRanges(ranged);
          return enableRandomSku ? fillRandomSkus(ranged.rows, usedSkus) : ranged.rows;
      };
      // We'll also accumulate in `allResults` for post-process check, but UI updates via state setters
      const allResults: any[] = []; 

      let currentFileIndex = 0;
      let simulatedFileProgress = 0;
      const totalItems = inputType === 'text' ? 1 : Math.max(1, files.length);

      const progressInterval = setInterval(() => {
          simulatedFileProgress += (90 - simulatedFileProgress) * 0.1;
          const baseProgress = (currentFileIndex / totalItems) * 100;
          const currentFileContribution = (simulatedFileProgress / 100) * (100 / totalItems);
          setProgress(Math.round(baseProgress + currentFileContribution));
      }, 500);

      if (inputType === 'text') {
          // TEXT MODE
          try {
              // `undefined` tier keeps the default 'fast' for already-transcribed
              // text; the fourth argument is the fallback notice.
              const result: any = await aiService.extractStructuredData(
                  textInput,
                  fullPrompt,
                  undefined,
                  (msg) => addLog(msg, 'warning'),
              );
              const extracted = Array.isArray(result) ? result : [result];
              // Price ranges -> one row, Price 0, range in Description — before
              // random SKUs, so a merged-away duplicate never gets one.
              const resultArray: any[] = processBatch(extracted, PASTED_TEXT);
              sources.push({ name: PASTED_TEXT, type: 'text/plain', size: new Blob([textInput]).size, status: resultArray.length ? 'Extracted' : 'No data' });

              if (resultArray.length > 0) {
                  allResults.push(...resultArray);
                  setMasterData(resultArray);
                  // Every row's columns, not the first row's: variant columns often first appear later.
                  setRawHeaders(collectHeaders(resultArray));
                  
                  resultArray.forEach((r: any) => {
                      const itemName = r['Product Name'] || r.Item || r.Name || r.name || r.item || r.Description || 'Unknown Item';
                      addLog(`Extracted: ${itemName}`, 'success');
                  });
              }
          } catch (e: any) {
              // Readable, localised sentence for the user; the raw provider error
              // (JSON inside JSON) only in the console.
              console.error('[OCR] text extraction failed:', e);
              failed++;
              sources.push({ name: PASTED_TEXT, type: 'text/plain', size: new Blob([textInput]).size, status: 'Failed', note: friendlyAiError(e, 'en') });
              addLog(`${t.aiErrors.textFailed} ${friendlyAiError(e, language)}`, 'error');
          }
          clearInterval(progressInterval);
          setProgress(100);
      } else {
          // FILE MODE
          for (let i = 0; i < files.length; i++) {
              currentFileIndex = i;
              simulatedFileProgress = 0;
              const file = files[i];
              addLog(`Processing file ${i + 1} of ${files.length}: ${file.file.name}...`, 'info');
              try {
                  const raw: any = file.text !== undefined
                      // Spreadsheet / Word input: the very call text mode uses, same prompt.
                      ? await aiService.extractStructuredData(file.text, fullPrompt, undefined, (msg) => addLog(msg, 'warning'))
                      : await aiService.extractFromMedia(
                      { data: file.base64Data, mimeType: file.mimeType },
                      fullPrompt,
                      (msg: string) => addLog(msg, 'success'),
                      // A model fallback is not progress, so it is not 'success'.
                      // It used to arrive on `onProgress` and therefore as a
                      // green line — the one thing on this screen a user should
                      // NOT read as everything going fine.
                      (msg) => addLog(msg, 'warning'),
                  );
                  const result: any[] = processBatch(Array.isArray(raw) ? raw : [], file.file.name);
                  sources.push({ name: file.file.name, type: file.mimeType || file.file.type, size: file.file.size, status: result.length ? 'Extracted' : 'No data' });

                  if (result.length > 0) {
                      allResults.push(...result);

                      result.forEach((r: any) => {
                          const itemName = r['Product Name'] || r.Item || r.Name || r.name || r.item || r.Description || 'Unknown Item';
                          addLog(`Extracted: ${itemName}`, 'success');
                      });

                      // Incremental Update
                      setMasterData(prev => {
                          const newData = [...prev, ...result];
                          return newData;
                      });
                      
                      // Add every column this batch brought, from ANY row. It used to
                      // take the first row of the first batch only, so variant columns
                      // that appeared later could not be mapped.
                      setRawHeaders(prev => collectHeaders(result, prev));
                  }
              } catch (e: any) {
                  console.error(`[OCR] extraction failed for ${file.file.name}:`, e);
                  failed++;
                  sources.push({ name: file.file.name, type: file.mimeType || file.file.type, size: file.file.size, status: 'Failed', note: friendlyAiError(e, 'en') });
                  addLog(`${t.aiErrors.fileFailed.replace('{file}', file.file.name)} ${friendlyAiError(e, language)}`, 'error');
              }
              setProgress(Math.round(((i + 1) / files.length) * 100));
          }
          clearInterval(progressInterval);
      }

      // Post-Process: the same name in two categories gets a letter per
      // category (utils/ocrRewaaExport.ts, unchanged from the inline version).
      let finalRows: any[] = allResults;
      if (allResults.length > 0) {
          const named = resolveDuplicateNames(allResults);
          finalRows = named.rows;
          if (named.modified > 0) addLog(`Auto-resolved ${named.modified} duplicate item names across different categories.`, 'info');
          setMasterData(finalRows);
      }

      if (finalRows.length > 0) {
          addLog(`${t.common.completed} ${finalRows.length} items extracted.`, 'success');
          setShowConfig(false); // Auto collapse config to show results
          if (rewaa) {
              finishRewaaRun(finalRows, sources, inputs, failed);
              const media = inputType === 'file' && doubleCheck ? files.filter((f) => f.text === undefined) : [];
              const reads: Record<string, SecondReadItem[]> = {};
              if (media.length) addLog(t.ocr.check.running, 'info');
              for (const f of media) {
                  try {
                      const answer = await aiService.processGeneralFile(
                          { data: f.base64Data, mimeType: f.mimeType }, SECOND_READ_PROMPT, (msg) => addLog(msg, 'warning'));
                      const items = parseSecondRead(answer);
                      if (items.length) reads[f.file.name] = items;
                      else addLog(t.ocr.check.unavailable.replace('{file}', f.file.name), 'warning');
                  } catch (e: unknown) {
                      console.error(`[OCR] second reading failed for ${f.file.name}:`, e);
                      addLog(t.ocr.check.unavailable.replace('{file}', f.file.name), 'warning');
                  }
              }
              setSecondReads(reads);
              setUncheckedFiles(media.filter((f) => !reads[f.file.name]).map((f) => f.file.name));
              setReviewReady(true);
          } else {
              // Not a product extraction: no automatic download (D9 still holds
              // here). The results bar's Export button produces the file.
              addLog(`Click Export to download the results.`, 'info');
          }
      } else {
          addLog("No data extracted.", 'warning');
      }
      setStatus(ProcessingStatus.COMPLETED);
  };

  // Exactly what the mapping panel shows, plus template defaults for columns
  // with no value (Sellable `yes`, Enable stock management `no`, prices 0 — but
  // never Retail Price). See utils/templateMapping.ts.
  const mapDataToTemplate = (rows: any[], mapping: Record<string, string>, templateHeaders: string[]) =>
      mapRowsToTemplate(rows, mapping, templateHeaders);

  /** `Mapped Simple` / `Mapped Variable` for templates loaded in the mapping panel. */
  const appendMappedSheets = (wb: XLSX.WorkBook, rows: Row[]) => {
      if (simpleTemplateFile && simpleHeaders.length > 0) {
          const out = rows.filter((r) => !isVariableRow(r)).map((r) => mapDataToTemplate([stripForSimple(r)], simpleMapping, simpleHeaders)[0]);
          if (out.length > 0) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out), "Mapped Simple");
      }
      if (varTemplateFile && varHeaders.length > 0) {
          const out = rows.filter((r) => isVariableRow(r)).map((r) => mapDataToTemplate([stripForVariable(r)], varMapping, varHeaders)[0]);
          if (out.length > 0) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(out), "Mapped Variable");
      }
  };

  /**
   * The Rewaa workbook: the six contract sheets, plus the mapped sheets when
   * the user loaded templates in the mapping panel.
   */
  const buildRewaaFile = (rows: Row[], sources: SourceInfo[], at: Date) => {
      const exported = buildRewaaExport(rows, sources, at);
      const wb = sheetsToWorkbook(XLSX, exported.sheets);
      appendMappedSheets(wb, rows);
      return { exported, bytes: new Uint8Array(writeWorkbookBuffer(wb)), baseName: exportBaseName(sources.map((s) => s.name), at) };
  };

  /**
   * End of an OCR → Rewaa run that extracted rows. Downloads by itself only
   * when every input extracted and the workbook built (D9 reversed for this
   * workflow, 2026-09-30). Called once, from the end of `handleProcess`, which
   * cannot run twice at a time — so a run makes at most one automatic download.
   */
  const finishRewaaRun = (rows: Row[], sources: SourceInfo[], inputs: RewaaRun['inputs'], failed: number) => {
      const completedAt = new Date();
      let built: ReturnType<typeof buildRewaaFile> | null = null;
      let error: string | undefined;
      try {
          built = buildRewaaFile(rows, sources, completedAt);
      } catch (e: unknown) {
          console.error('[OCR] Rewaa workbook failed:', e);
          error = e instanceof Error ? e.message : String(e);
          addLog(`Rewaa file could not be generated: ${error}`, 'error');
      }
      const decision = autoExportDecision({ rows: rows.length, failedInputs: failed, built: built !== null });
      if (decision === 'download' && built && bridgeTask) {
          addLog(`${built.baseName}.xlsx is ready — it goes back to the Zoho task after the review (no download).`, 'info');
      } else if (decision === 'download' && built) {
          downloadBytes(built.bytes, `${built.baseName}.xlsx`, XLSX_MIME);
          addLog(`Downloaded ${built.baseName}.xlsx automatically.`, 'success');
      } else if (decision === 'hold') {
          addLog(`${failed} file(s) failed: not downloaded automatically. Use Download Excel after reviewing.`, 'warning');
      }
      setRewaaRun({
          completedAt, sources, inputs, failed, error,
          outcome: !built ? 'build-failed' : decision === 'download' ? 'downloaded' : 'held',
          fileName: built ? `${built.baseName}.xlsx` : '',
          notIdentical: built?.exported.counts.notIdentical ?? 0,
      });
  };

  const downloadRewaaExcel = () => {
      if (!rewaaRun || masterData.length === 0) return;
      try {
          const built = buildRewaaFile(masterData, rewaaRun.sources, rewaaRun.completedAt);
          downloadBytes(built.bytes, `${built.baseName}.xlsx`, XLSX_MIME);
          addLog(`Exported ${built.baseName}.xlsx.`, 'success');
      } catch (e: unknown) {
          addLog(`Rewaa file could not be generated: ${e instanceof Error ? e.message : String(e)}`, 'error');
      }
  };

  const sendRewaaToZoho = (auto = false) => {
      if (!bridgeTask || !rewaaRun || masterData.length === 0) return;
      if (!auto && review.open > 0 && !window.confirm(t.ocr.rewaa.sendAnywayConfirm.replace('{n}', String(review.open)))) return;
      try {
          const built = buildRewaaFile(masterData, rewaaRun.sources, rewaaRun.completedAt);
          postToUserscript({
              type: MSG.result, taskId: bridgeTask.id, fileName: `${built.baseName}.xlsx`,
              base64: bytesToBase64(built.bytes), rows: masterData.length,
          });
          setBridgeSent(`${built.baseName}.xlsx`);
          addLog(`Sent ${built.baseName}.xlsx (${masterData.length} rows) back to Zoho task ${bridgeTask.name || bridgeTask.id}.`, 'success');
          if (auto) addLog(t.ocr.rewaa.autoSent, 'success');
      } catch (e: unknown) {
          addLog(`Rewaa file could not be generated: ${e instanceof Error ? e.message : String(e)}`, 'error');
      }
  };

  // Opened from Zoho: start once the files are in.
  useEffect(() => {
      if (!autoStart || files.length === 0 || status === ProcessingStatus.PROCESSING) return;
      setAutoStart(false);
      void handleProcess();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- handleProcess is recreated every render; depending on it would re-trigger the auto-start
  }, [autoStart, files, status]);

  // Opened from Zoho: send back by itself once the review has nothing open — right
  // after the run when it is clean, or as soon as the last flag is handled.
  // Never after a run where a file failed (held) or the workbook did not build.
  useEffect(() => {
      if (!bridgeTask || bridgeSent || !reviewReady || !crossChecked || !rewaaRun || rewaaRun.outcome !== 'downloaded') return;
      if (status !== ProcessingStatus.COMPLETED || review.open > 0 || masterData.length === 0) return;
      sendRewaaToZoho(true);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- sendRewaaToZoho is recreated every render; bridgeSent is the real re-send guard
  }, [bridgeTask, bridgeSent, reviewReady, crossChecked, rewaaRun, status, review.open, masterData]);

  /**
   * Hands this run to Auto Import: Rewaa's two template sheets only (the
   * Generic copies would read every product twice), written and read back with
   * the app's own reader — the same file a user would download and upload.
   */
  const sendToImport = async () => {
      if (!onSendToImport || !rewaaRun || masterData.length === 0 || handoffBusy) return;
      if (!reviewReady || review.open > 0) return;
      setHandoffBusy(true);
      setHandoffError(null);
      try {
          const exported = buildRewaaExport(masterData, rewaaRun.sources, rewaaRun.completedAt);
          const wb = sheetsToWorkbook(XLSX, handoffSheets(exported));
          const name = `${exportBaseName(rewaaRun.sources.map((s) => s.name), rewaaRun.completedAt)}.xlsx`;
          const data = await readExcelFile(new File([writeWorkbookBuffer(wb)], name, { type: XLSX_MIME }));
          addLog(`Sent ${name} (${masterData.length} rows) to Auto Import.`, 'success');
          onSendToImport(data, productCount(masterData));
      } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          setHandoffError(msg); // shown on the card: the logs footer is closed by default
          addLog(`Could not send to Auto Import: ${msg}`, 'error');
      } finally {
          setHandoffBusy(false);
      }
  };

  const downloadRewaaZip = async () => {
      if (!rewaaRun || masterData.length === 0 || zipBusy) return;
      setZipBusy(true);
      setZipError(null);
      try {
          const built = buildRewaaFile(masterData, rewaaRun.sources, rewaaRun.completedAt);
          const zip = await buildBundle(JSZip, {
              baseName: built.baseName, workbook: built.bytes, exported: built.exported,
              sources: rewaaRun.inputs, sourceInfo: rewaaRun.sources, extractedAt: rewaaRun.completedAt,
          });
          downloadBytes(zip, `${built.baseName}.zip`, ZIP_MIME);
          addLog(`Exported ${built.baseName}.zip.`, 'success');
      } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          setZipError(msg);
          addLog(`ZIP could not be created: ${msg}`, 'error');
      } finally {
          setZipBusy(false);
      }
  };

  const exportData = (dataToExport: any[]) => {
      if (dataToExport.length === 0) return;

      const wb = XLSX.utils.book_new();
      const simpleOn = !!simpleTemplateFile && simpleHeaders.length > 0;
      const varOn = !!varTemplateFile && varHeaders.length > 0;

      // Route, strip and map each row ONCE, keeping it paired with its source,
      // so the audit columns on sheet 1 describe exactly the rows written to
      // sheets 2 and 3. Routing and stripping are unchanged from before — they
      // moved to utils/templateMapping.ts so they can be tested.
      const routed = dataToExport.map((row) => {
          const variable = isVariableRow(row);
          const stripped = variable ? stripForVariable(row) : stripForSimple(row);
          const mapped = variable
              ? (varOn ? mapDataToTemplate([stripped], varMapping, varHeaders)[0] : stripped)
              : (simpleOn ? mapDataToTemplate([stripped], simpleMapping, simpleHeaders)[0] : stripped);
          return { row, variable, stripped, mapped };
      });

      // 1. All Data Sheet. When a REWAA template is loaded, each row also says
      // whether its data arrived intact in that file — TRUE only for the sheet
      // it was routed to, and only if every compared field matches.
      const auditSimple = simpleOn && isRewaaTemplate(simpleHeaders);
      const auditVar = varOn && isRewaaTemplate(varHeaders);
      const allRows = routed.map(({ row, variable, stripped, mapped }) => {
          if (!auditSimple && !auditVar) return row;
          const out: Record<string, unknown> = { ...row };
          // Compared against the row actually fed to the mapper, so the
          // deliberate stripping of option/SKU columns can never read as loss.
          if (auditSimple) out['In Rewaa Simple'] = !variable && matchesTemplate(stripped, mapped, simpleHeaders);
          if (auditVar) out['In Rewaa Variable'] = variable && matchesTemplate(stripped, mapped, varHeaders);
          return out;
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(allRows), "All Extracted Data");

      // 2. Simple Products Sheet (Mapped if template exists)
      const simpleOut = routed.filter((r) => !r.variable).map((r) => r.mapped);
      if (simpleOut.length > 0) {
          XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(simpleOut), simpleOn ? "Mapped Simple" : "Simple Products");
      }

      // 3. Variable Products Sheet (Mapped if template exists)
      const varOut = routed.filter((r) => r.variable).map((r) => r.mapped);
      if (varOut.length > 0) {
          XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(varOut), varOn ? "Mapped Variable" : "Variable Products");
      }

      saveWorkbook(wb, `OCR_Extract_${Date.now()}.xlsx`);
      addLog("Exported successfully (Split & Mapped).", 'success');
  };

  const handleExport = () => {
      // A Rewaa run exports its Rewaa workbook; anything else the plain one.
      if (rewaaRun) downloadRewaaExcel();
      else exportData(masterData);
  };

  return (
      <div className="space-y-6">
          {!hasKey && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-4" data-testid="ocr-no-key">
                  <p className="font-bold text-slate-800">🔑 {t.ocr.rewaa.noKeyTitle}</p>
                  <p className="mt-1 text-sm text-slate-700">{t.ocr.rewaa.noKeyBody}</p>
                  {onAddKey && <button onClick={onAddKey} className="mt-3 bg-indigo-600 text-white px-4 py-2 rounded text-sm font-bold hover:bg-indigo-700" data-testid="ocr-add-key">{t.ocr.rewaa.noKeyButton}</button>}
              </div>
          )}
          {/* CONFIGURATION PANEL */}
          <div className="bg-white rounded-lg border border-slate-200 shadow-sm overflow-hidden">
              <div 
                className="p-4 bg-slate-50 border-b border-slate-100 flex justify-between items-center cursor-pointer"
                onClick={() => setShowConfig(!showConfig)}
              >
                  <h3 className="font-bold text-slate-700 flex items-center">
                      <ScanText size={20} className="mr-2 text-indigo-600"/> OCR Extraction
                  </h3>
                  {showConfig ? <ChevronUp size={18} className="text-slate-400"/> : <ChevronDown size={18} className="text-slate-400"/>}
              </div>
              
              {showConfig && (
                  <div className="p-6 space-y-6 animate-in slide-in-from-top-2">
                      
                      {/* Input Mode Toggle */}
                      <div className="flex bg-slate-100 p-1 rounded-lg w-fit">
                          <button onClick={() => setInputType('file')} className={`flex items-center gap-2 px-4 py-2 rounded-md text-xs font-bold transition-all ${inputType === 'file' ? 'bg-white text-indigo-600 shadow' : 'text-slate-500 hover:text-slate-700'}`}>
                              <UploadCloud size={14}/> Upload Files
                          </button>
                          <button onClick={() => setInputType('text')} className={`flex items-center gap-2 px-4 py-2 rounded-md text-xs font-bold transition-all ${inputType === 'text' ? 'bg-white text-indigo-600 shadow' : 'text-slate-500 hover:text-slate-700'}`}>
                              <Clipboard size={14}/> Paste Text
                          </button>
                      </div>

                      {/* Input Area */}
                      {inputType === 'file' ? (
                          <div className="border-2 border-dashed border-slate-300 rounded-xl p-8 flex flex-col items-center justify-center hover:bg-slate-50 transition-all cursor-pointer relative">
                              <input type="file" multiple accept="image/*,.pdf,.xlsx,.xls,.csv,.tsv,.docx,.doc" onChange={handleFileUpload} className="absolute inset-0 opacity-0 cursor-pointer"/>
                              <UploadCloud size={40} className="text-slate-300 mb-4"/>
                              <p className="text-slate-600 font-bold">{t.ocr.uploadTitle}</p>
                              <p className="text-slate-400 text-sm">JPG, PNG, PDF, Excel, CSV, Word (.docx)</p>
                          </div>
                      ) : (
                          <div className="relative">
                              <textarea 
                                  value={textInput}
                                  onChange={(e) => setTextInput(e.target.value)}
                                  placeholder="Paste raw text here (e.g. from a PDF or website)..."
                                  className="w-full h-40 p-4 border rounded-xl bg-slate-50 text-sm focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
                              />
                              <button onClick={() => setTextInput('')} className="absolute top-2 right-2 text-slate-400 hover:text-red-500 p-1 bg-white rounded-full shadow-sm"><X size={14}/></button>
                          </div>
                      )}

                      {/* File List (Only for File Mode) */}
                      {inputType === 'file' && files.length > 0 && (
                          <div>
                              <h4 className="text-sm font-bold text-slate-700 mb-2">Files ({files.length})</h4>
                              <div className="flex gap-2 overflow-x-auto pb-2">
                                  {files.map(f => (
                                      <div key={f.id} className="relative w-20 h-20 border rounded-lg overflow-hidden shrink-0 group">
                                          {f.text !== undefined ? (
                                              <div className="w-full h-full flex items-center justify-center bg-emerald-50 text-emerald-700 text-[10px] font-bold uppercase">
                                                  {f.file.name.split('.').pop()}
                                              </div>
                                          ) : f.mimeType.includes('image') ? (
                                              <img
                                                src={f.previewUrl}
                                                alt={`Preview of ${f.file.name}`}
                                                className="w-full h-full object-cover"
                                              />
                                          ) : (
                                              <div className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-400">PDF</div>
                                          )}
                                          <button onClick={() => removeFile(f.id)} className="absolute top-1 right-1 bg-red-500 text-white rounded-full p-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                              <Trash2 size={12}/>
                                          </button>
                                      </div>
                                  ))}
                              </div>
                          </div>
                      )}

                      {/* Templates Grid */}
                      <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-3">Extraction Template</label>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                              {templates.map(tmpl => (
                                  <button
                                      key={tmpl.id}
                                      onClick={() => { setActiveTemplate(tmpl.id); setUseSchema(false); }}
                                      className={`p-3 rounded-lg border text-left transition-all flex flex-col gap-2 ${activeTemplate === tmpl.id && !useSchema ? 'border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600' : 'border-slate-200 hover:border-indigo-300'}`}
                                  >
                                      <tmpl.icon size={20} className={activeTemplate === tmpl.id && !useSchema ? 'text-indigo-600' : 'text-slate-400'}/>
                                      <span className={`text-xs font-bold ${activeTemplate === tmpl.id && !useSchema ? 'text-indigo-700' : 'text-slate-600'}`}>{tmpl.label}</span>
                                  </button>
                              ))}
                          </div>
                      </div>

                      {/* Schema Builder Toggle */}
                      <div className="border-t border-slate-100 pt-4">
                          <label className="flex items-center gap-2 cursor-pointer mb-4">
                              <input type="checkbox" checked={useSchema} onChange={e => setUseSchema(e.target.checked)} className="rounded text-indigo-600"/>
                              <span className="font-bold text-slate-700 flex items-center gap-2"><LayoutTemplate size={16}/> Custom Schema Builder</span>
                          </label>
                          
                          {useSchema && (
                              <div className="bg-slate-50 p-4 rounded-lg border border-slate-200 space-y-3">
                                  {schemaFields.map((field, idx) => (
                                      <div key={idx} className="flex gap-2 items-center">
                                          <input 
                                              value={field.name} 
                                              onChange={e => { const n = [...schemaFields]; n[idx].name = e.target.value; setSchemaFields(n); }}
                                              className="w-1/3 p-2 border rounded text-xs" placeholder="Field Name"
                                          />
                                          <input 
                                              value={field.desc} 
                                              onChange={e => { const n = [...schemaFields]; n[idx].desc = e.target.value; setSchemaFields(n); }}
                                              className="flex-1 p-2 border rounded text-xs" placeholder="Description / Type"
                                          />
                                          <button onClick={() => setSchemaFields(prev => prev.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-500"><X size={14}/></button>
                                      </div>
                                  ))}
                                  <button onClick={() => setSchemaFields([...schemaFields, {name: '', desc: ''}])} className="text-xs font-bold text-indigo-600 flex items-center gap-1">
                                      <Plus size={12}/> Add Field
                                  </button>
                              </div>
                          )}
                      </div>

                      {/* Additional Instructions */}
                      <div>
                          <label className="block text-xs font-bold text-slate-500 uppercase mb-2">Additional Instructions</label>
                          <textarea
                              value={instruction}
                              onChange={(e) => setInstruction(e.target.value)}
                              className="w-full p-3 border rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 outline-none placeholder-slate-400"
                              placeholder={language === 'ar' ? 'مثال: ترجم إلى العربية، افصل المقاسات، أنشئ SKU...' : 'e.g. Translate to Arabic, Split variants, Generate SKUs...'}
                              rows={3}
                          />
                          <div className="mt-2 p-3 bg-blue-50 border border-blue-100 rounded text-xs text-blue-800">
                              <div className="flex items-center gap-2 font-bold mb-1"><Info size={14}/> Active Features:</div>
                              <ul className="list-disc list-inside space-y-0.5 ml-1 text-blue-700">
                                  <li>Auto-Translation, Variant Splitting, and Random SKU Generation are enabled by default.</li>
                              </ul>
                          </div>
                          <label className="mt-2 flex items-start gap-2 text-xs text-slate-700 cursor-pointer" title={t.ocr.check.doubleCheckHint}>
                              <input type="checkbox" className="mt-0.5" checked={doubleCheck} onChange={(e) => setDoubleCheck(e.target.checked)} data-testid="ocr-double-check"/>
                              <span><span className="font-bold flex items-center gap-1 inline-flex"><ShieldCheck size={13}/> {t.ocr.check.doubleCheck}</span> — {t.ocr.check.doubleCheckHint}</span>
                          </label>
                      </div>

                      {/* Action */}
                      <div className="flex justify-end pt-4 border-t border-slate-100">
                          <button 
                              onClick={handleProcess} 
                              disabled={!hasKey || (inputType === 'file' && files.length === 0) || (inputType === 'text' && !textInput) || status === ProcessingStatus.PROCESSING}
                              className="bg-indigo-600 text-white px-8 py-3 rounded-lg font-bold hover:bg-indigo-700 flex items-center gap-2 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                              {status === ProcessingStatus.PROCESSING ? <div className="animate-spin rounded-full h-5 w-5 border-2 border-white border-t-transparent"></div> : <Zap size={18}/>}
                              {t.ocr.extractBtn}
                          </button>
                      </div>
                  </div>
              )}
          </div>

          {status === ProcessingStatus.PROCESSING && <ProgressBar progress={progress} label={t.common.processing} />}

          {/* OCR → REWAA RESULT */}
          {rewaaRun && status === ProcessingStatus.COMPLETED && (
              <div
                role="status"
                aria-live="polite"
                data-testid="ocr-rewaa-result"
                className={`rounded-lg border p-4 shadow-sm ${rewaaRun.outcome === 'downloaded' ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}
              >
                  <p className="font-bold text-slate-800 flex items-center gap-2">
                      <CheckCircle size={18} className={rewaaRun.outcome === 'downloaded' ? 'text-emerald-600' : 'text-amber-600'}/>
                      {rewaaRun.failed > 0 ? t.ocr.rewaa.completeWithErrors : t.ocr.rewaa.complete}
                  </p>
                  <ul className="mt-2 space-y-1 text-sm text-slate-700">
                      {rewaaRun.outcome === 'build-failed' ? (
                          <li>✗ {t.ocr.rewaa.buildFailed.replace('{msg}', rewaaRun.error ?? '')}</li>
                      ) : (
                          <>
                              <li>✓ {t.ocr.rewaa.generated.replace('{file}', rewaaRun.fileName)}</li>
                              {rewaaRun.outcome === 'downloaded'
                                  ? (bridgeTask ? null : <li>✓ {t.ocr.rewaa.autoDownloaded}</li>)
                                  : <li>⚠ {t.ocr.rewaa.held.replace('{n}', String(rewaaRun.failed)).replace('{total}', String(rewaaRun.sources.length))}</li>}
                              {rewaaRun.notIdentical > 0 && <li>⚠ {t.ocr.rewaa.review.replace('{n}', String(rewaaRun.notIdentical))}</li>}
                          </>
                      )}
                  </ul>
                  {rewaaRun.outcome !== 'build-failed' && (
                      <div className="mt-3 flex flex-wrap gap-2">
                          {onSendToImport && (
                              <button onClick={() => void sendToImport()} disabled={!canHandoff || handoffBusy} data-testid="ocr-send-to-import" aria-describedby="ocr-send-hint"
                                className={`${!canHandoff ? 'bg-slate-300 text-slate-600 cursor-not-allowed' : crossChecked ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm' : 'bg-white text-indigo-700 border border-indigo-300 hover:bg-indigo-50'} px-5 py-2 rounded text-sm font-bold flex items-center gap-2 disabled:opacity-80`}>
                                  <ArrowRight size={16} className="rtl:rotate-180"/> {t.ocr.rewaa.sendToImport}
                              </button>
                          )}
                          <button onClick={downloadRewaaExcel} className={`${onSendToImport ? 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50' : 'bg-green-600 text-white hover:bg-green-700 shadow-sm'} px-4 py-2 rounded text-sm font-bold flex items-center gap-2`}>
                              <Download size={16}/> {t.ocr.rewaa.downloadExcel}
                          </button>
                          <button onClick={downloadRewaaZip} disabled={zipBusy} className={`${onSendToImport ? 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50' : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm'} px-4 py-2 rounded text-sm font-bold flex items-center gap-2 disabled:opacity-60`}>
                              <Download size={16}/> {zipBusy ? t.ocr.rewaa.zipBusy : t.ocr.rewaa.downloadZip}
                          </button>
                          {bridgeTask && (
                              <button onClick={() => sendRewaaToZoho()} data-testid="ocr-send-zoho" className={`${review.open > 0 ? 'bg-slate-500 hover:bg-slate-600' : 'bg-orange-600 hover:bg-orange-700'} text-white px-4 py-2 rounded text-sm font-bold flex items-center gap-2 shadow-sm disabled:opacity-60`}>
                                  <Send size={16}/> {review.open > 0
                                      ? t.ocr.rewaa.sendAnyway.replace('{n}', String(review.open))
                                      : t.ocr.rewaa.sendToZoho.replace('{task}', bridgeTask.name || bridgeTask.id)}
                              </button>
                          )}
                      </div>
                  )}
                  {onSendToImport && rewaaRun.outcome !== 'build-failed' && (
                      <p id="ocr-send-hint" role="status" aria-live="polite" className="mt-2 text-xs text-slate-600" data-testid="ocr-send-hint">
                          {!canHandoff ? (review.open > 0 ? `🔒 ${t.ocr.rewaa.sendToImportLocked.replace('{n}', String(review.open))}` : t.ocr.rewaa.sendToImportWait)
                            : crossChecked ? t.ocr.rewaa.sendToImportHint
                            : `⚠ ${t.ocr.rewaa.sendToImportUnchecked.replace('{files}', uncheckedFiles.join(', '))}`}
                      </p>
                  )}
                  {handoffError && <p role="alert" className="mt-2 text-sm text-red-700" data-testid="ocr-send-error">{t.ocr.rewaa.sendToImportFailed.replace('{msg}', handoffError)}</p>}
                  {zipError && <p className="mt-2 text-sm text-red-700">{t.ocr.rewaa.zipFailed.replace('{msg}', zipError)}</p>}
                  {bridgeSent && <p role="status" className="mt-2 text-sm text-emerald-700">✓ {t.ocr.rewaa.sentToZoho.replace('{file}', bridgeSent)}</p>}
              </div>
          )}

          {/* REVIEW: the rows to look at (utils/ocrReview.ts) */}
          {rewaaRun && reviewReady && masterData.length > 0 && (
              <div data-testid="ocr-review" role="status" aria-live={review.errors > 0 ? 'assertive' : 'polite'} className={`rounded-lg border p-4 shadow-sm ${review.open === 0 && crossChecked ? 'bg-emerald-50 border-emerald-200' : review.open === 0 ? 'bg-amber-50 border-amber-200' : review.errors > 0 ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}>
                  {review.open === 0 ? (
                      <>
                          <p className="font-bold text-emerald-800 flex items-center gap-2"><ShieldCheck size={18}/> {t.ocr.check.clean.replace('{n}', String(masterData.length))}</p>
                          {!crossChecked && <p className="mt-1 text-sm text-amber-800">⚠ {t.ocr.check.notCrossChecked.replace('{files}', uncheckedFiles.join(', '))}</p>}
                      </>
                  ) : (
                      <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-bold text-slate-800 flex items-center gap-2">
                                  <ShieldCheck size={18}/> {t.ocr.check.summary.replace('{n}', String(review.open))}
                                  {review.errors > 0 && <span className="text-xs bg-red-600 text-white rounded px-2 py-0.5">{t.ocr.check.errors.replace('{n}', String(review.errors))}</span>}
                                  {review.warns > 0 && <span className="text-xs bg-amber-500 text-white rounded px-2 py-0.5">{t.ocr.check.warns.replace('{n}', String(review.warns))}</span>}
                              </p>
                              <label className="text-xs text-slate-700 flex items-center gap-1 cursor-pointer">
                                  <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)}/> {t.ocr.check.flaggedOnly}
                              </label>
                          </div>
                          {!crossChecked && <p className="mt-1 text-sm text-amber-800">⚠ {t.ocr.check.notCrossChecked.replace('{files}', uncheckedFiles.join(', '))}</p>}
                          <ul className="mt-3 space-y-1.5 text-sm max-h-80 overflow-auto">
                              {Array.from(review.byRow.entries()).map(([row, fs]) => {
                                  const err = fs.some((f) => f.level === 'error');
                                  const sugg = [...new Set(fs.flatMap((f) => f.suggestions ?? []))];
                                  return (
                                      <li key={rowKey(row)} data-testid="ocr-review-item" className="flex flex-wrap items-center gap-2 bg-white/70 rounded px-2 py-1.5 border border-slate-200">
                                          <span>{err ? '🔴' : '🟠'}</span>
                                          <span className="font-bold" dir="auto">{String(row['Product Name'] || '—')}</span>
                                          {(row['Option 1 Value'] as string) && <span className="text-xs text-slate-500" dir="auto">({String(row['Option 1 Value'])})</span>}
                                          <span className="font-mono text-xs bg-slate-100 rounded px-1.5">{String(row['Retail Price'] ?? '') || '—'}</span>
                                          <span className="text-xs text-slate-600">{fs.map((f) => t.ocr.check.codes[f.code].replace('{d}', f.detail ?? '')).join(' · ')}</span>
                                          <span className="ml-auto flex gap-1">
                                              {sugg.map((p) => (
                                                  <button key={p} onClick={() => setRowPrice(row, p)} aria-label={`${t.ocr.check.use.replace('{p}', String(p))}: ${String(row['Product Name'] ?? '')}`} className="text-xs bg-indigo-600 text-white rounded px-2 py-0.5 hover:bg-indigo-700">{t.ocr.check.use.replace('{p}', String(p))}</button>
                                              ))}
                                              <button onClick={() => replaceRow(row, null)} aria-label={`${t.ocr.check.del}: ${String(row['Product Name'] ?? '')}`} className="text-xs bg-white border border-red-300 text-red-700 rounded px-2 py-0.5 hover:bg-red-50">{t.ocr.check.del}</button>
                                              <button onClick={() => dismissRow(row)} aria-label={`${t.ocr.check.ok}: ${String(row['Product Name'] ?? '')}`} className="text-xs bg-white border border-slate-300 text-slate-700 rounded px-2 py-0.5 hover:bg-slate-50">{t.ocr.check.ok}</button>
                                          </span>
                                      </li>
                                  );
                              })}
                              {review.missing.length > 0 && <li className="pt-2 text-xs font-bold text-slate-600">{t.ocr.check.missingTitle}</li>}
                              {review.missing.map((m) => (
                                  <li key={m.key} data-testid="ocr-review-missing" className="flex flex-wrap items-center gap-2 bg-white/70 rounded px-2 py-1.5 border border-slate-200">
                                      <span>🟠</span>
                                      <span className="font-bold" dir="auto">{m.name}</span>
                                      <span className="font-mono text-xs bg-slate-100 rounded px-1.5">{m.price}</span>
                                      <span className="ml-auto flex gap-1">
                                          <button onClick={() => addMissing(m)} aria-label={`${t.ocr.check.add}: ${m.name}`} className="text-xs bg-indigo-600 text-white rounded px-2 py-0.5 hover:bg-indigo-700">{t.ocr.check.add}</button>
                                          <button onClick={() => setDismissedMissing((prev) => new Set(prev).add(m.key))} aria-label={`${t.ocr.check.ok}: ${m.name}`} className="text-xs bg-white border border-slate-300 text-slate-700 rounded px-2 py-0.5 hover:bg-slate-50">{t.ocr.check.ok}</button>
                                      </span>
                                  </li>
                              ))}
                          </ul>
                      </>
                  )}
              </div>
          )}

          {/* RESULTS AREA */}
          {masterData.length > 0 && (
              <div className="bg-white rounded-lg border border-slate-200 shadow-sm overflow-hidden animate-in fade-in slide-in-from-bottom-4">
                  {/* Toolbar */}
                  <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap justify-between items-center gap-3">
                      <div className="flex items-center gap-2">
                          <div className="flex bg-white rounded border border-slate-300 p-0.5">
                              <button onClick={() => setResultTab('all')} className={`px-3 py-1 text-xs font-bold rounded ${resultTab === 'all' ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500'}`}>All</button>
                              <button onClick={() => setResultTab('simple')} className={`px-3 py-1 text-xs font-bold rounded ${resultTab === 'simple' ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500'}`}>Simple</button>
                              <button onClick={() => setResultTab('variable')} className={`px-3 py-1 text-xs font-bold rounded ${resultTab === 'variable' ? 'bg-indigo-100 text-indigo-700' : 'text-slate-500'}`}>Variable</button>
                          </div>
                          {inputType === 'file' && (
                              <>
                                <div className="h-4 w-px bg-slate-300 mx-2"></div>
                                <button onClick={() => setShowSplitView(!showSplitView)} className={`flex items-center gap-1 px-3 py-1.5 rounded text-xs font-bold border transition-colors ${showSplitView ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-white text-slate-600 border-slate-300'}`}>
                                    <Split size={14}/> Verify Mode
                                </button>
                              </>
                          )}
                      </div>
                      
                      <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500 font-bold">{processedData.length} Items</span>
                          <button onClick={handleExport} className="bg-green-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-green-700 flex items-center gap-1 shadow-sm">
                              <Download size={14}/> Export
                          </button>
                      </div>
                  </div>

                  {/* Content Area */}
                  <div className={`flex ${showSplitView ? 'h-[600px]' : 'h-auto max-h-[600px]'}`}>
                      
                      {/* Left: Split View (Image/PDF) */}
                      {showSplitView && inputType === 'file' && (
                          <div className="w-1/3 border-r border-slate-200 bg-slate-800 flex items-center justify-center p-4 relative">
                              {files.length > 0 ? (
                                  <div className="relative w-full h-full">
                                      {files[0].text !== undefined ? (
                                        <pre className="w-full h-full overflow-auto whitespace-pre-wrap text-xs p-3 bg-white rounded" dir="auto" aria-label="Text that will be sent for extraction">{files[0].text.slice(0, 20_000)}</pre>
                                      ) : files[0].mimeType.includes("pdf") ? (
                                        <iframe src={files[0].previewUrl} className="w-full h-full rounded" title="Source PDF" />
                                      ) : (
                                        <img src={files[0].previewUrl} className="object-contain w-full h-full rounded" alt="Source" />
                                      )}
                                      <div className="absolute top-2 left-2 bg-black/50 text-white text-[10px] px-2 py-1 rounded">Source: {files[0].file.name}</div>
                                  </div>
                              ) : (
                                  <span className="text-slate-500">No source file</span>
                              )}
                          </div>
                      )}

                      {/* Right: Data Table */}
                      <div className="flex-1 overflow-hidden flex flex-col">
                          <div className="flex-1 overflow-auto">
                              <table className="w-full text-xs text-left border-collapse">
                                  <thead className="bg-slate-100 text-slate-600 sticky top-0 z-10 shadow-sm">
                                      <tr>
                                          {rawHeaders.map(h => (
                                              <th key={h} className="p-2 border-b min-w-[120px]">
                                                  <div className="flex flex-col gap-1">
                                                      <button onClick={() => handleSort(h)} className="font-bold flex items-center gap-1 hover:text-indigo-600">
                                                          {h} <ArrowRight size={10} className={sortConfig?.key === h ? 'text-indigo-600' : 'text-transparent'}/>
                                                      </button>
                                                      <input 
                                                          placeholder="Filter..." 
                                                          className="w-full px-1.5 py-0.5 border rounded text-[10px] focus:border-indigo-500 outline-none font-normal"
                                                          value={filters[h] || ''}
                                                          onChange={e => handleFilterChange(h, e.target.value)}
                                                      />
                                                  </div>
                                              </th>
                                          ))}
                                      </tr>
                                  </thead>
                                  <tbody>
                                      {(flaggedOnly ? processedData.filter((r) => review.byRow.has(r)) : processedData).map((row) => (
                                          <tr 
                                            key={rowKey(row)} 
                                            title={review.byRow.get(row)?.map((f) => t.ocr.check.codes[f.code as keyof typeof t.ocr.check.codes].replace('{d}', f.detail ?? '')).join(' · ')}
                                            className={`hover:bg-indigo-50 border-b border-slate-100 last:border-0 cursor-pointer ${activeRow === row ? 'bg-indigo-50' : review.byRow.get(row)?.some((f) => f.level === 'error') ? 'bg-red-50' : review.byRow.has(row) ? 'bg-amber-50' : ''}`}
                                            onClick={() => setActiveRow(row)}
                                          >
                                              {rawHeaders.map(h => (
                                                  <td key={h} className="p-2 truncate max-w-[200px] border-r border-transparent">
                                                      {String(row[h] || "")}
                                                  </td>
                                              ))}
                                          </tr>
                                      ))}
                                  </tbody>
                              </table>
                          </div>
                      </div>
                  </div>
                  
                  {/* Advanced Mapping Section (Bottom of Results) */}
                  <div className="border-t border-slate-200 p-4 bg-slate-50">
                      <div className="flex items-center justify-between mb-3">
                          <h4 className="font-bold text-sm text-slate-700 flex items-center gap-2"><Settings size={16}/> Advanced: Template Mapping</h4>
                          <div className="flex bg-white rounded border border-slate-200 p-0.5">
                              <button onClick={() => setMappingTab('simple')} className={`px-3 py-1 text-xs font-bold rounded ${mappingTab === 'simple' ? 'bg-slate-200 text-slate-800' : 'text-slate-500'}`}>Simple Template</button>
                              <button onClick={() => setMappingTab('variable')} className={`px-3 py-1 text-xs font-bold rounded ${mappingTab === 'variable' ? 'bg-slate-200 text-slate-800' : 'text-slate-500'}`}>Variable Template</button>
                          </div>
                      </div>
                      
                      <div className="flex gap-4 items-center mb-4">
                          <label className="flex items-center gap-2 px-3 py-2 bg-white border border-slate-300 rounded cursor-pointer hover:bg-slate-50 transition-colors">
                              <UploadCloud size={16} className="text-slate-400"/>
                              <span className="text-xs font-bold text-slate-600">
                                  {mappingTab === 'simple' 
                                      ? (simpleTemplateFile ? simpleTemplateFile.name : "Upload Simple Excel Template")
                                      : (varTemplateFile ? varTemplateFile.name : "Upload Variable Excel Template")
                                  }
                              </span>
                              <input type="file" className="hidden" accept=".xlsx,.xls,.csv" onChange={(e) => handleTemplateUpload(e, mappingTab)}/>
                          </label>
                          {(mappingTab === 'simple' ? simpleTemplateFile : varTemplateFile) && (
                              <button onClick={() => clearTemplate(mappingTab)} className="text-red-500 hover:bg-red-50 p-1 rounded">
                                  <Trash2 size={16}/>
                              </button>
                          )}
                          <p className="text-[10px] text-slate-400">
                              Upload an Excel file with headers to automatically map extracted data to your format.
                          </p>
                      </div>

                      {/* Manual Mapping UI */}
                      {(mappingTab === 'simple' ? simpleTemplateFile : varTemplateFile) && (
                          <div className="bg-white border border-slate-200 rounded-lg p-4">
                              <h5 className="text-xs font-bold text-slate-600 mb-3 flex items-center gap-2"><MapIcon size={14}/> Column Mapper ({mappingTab})</h5>
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto pr-2 custom-scrollbar">
                                  {(mappingTab === 'simple' ? simpleHeaders : varHeaders).map((tmplHead, idx) => (
                                      <div key={idx} className="flex items-center gap-2 bg-slate-50 p-2 rounded border border-slate-100">
                                          <span className="text-[10px] font-bold text-slate-700 w-1/3 truncate" title={tmplHead}>{tmplHead}</span>
                                          <ArrowRight size={10} className="text-slate-400"/>
                                          <select 
                                              className="flex-1 text-[10px] p-1 border rounded bg-white"
                                              value={(mappingTab === 'simple' ? simpleMapping : varMapping)[tmplHead] || ""}
                                              onChange={(e) => updateMapping(mappingTab, tmplHead, e.target.value)}
                                          >
                                              <option value="">-- Ignore --</option>
                                              {rawHeaders.map(h => (
                                                  <option key={h} value={h}>{h}</option>
                                              ))}
                                          </select>
                                      </div>
                                  ))}
                              </div>
                          </div>
                      )}
                  </div>
              </div>
          )}
      </div>
  );
};

export default OcrTab;