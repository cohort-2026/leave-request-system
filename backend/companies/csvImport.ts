export type CsvRecord = {
  rowNumber: number;
  fields: string[];
};

export class CsvParseError extends Error {
  constructor(
    message: string,
    readonly rowNumber: number,
  ) {
    super(message);
    this.name = "CsvParseError";
  }
}

export function parseCsv(input: string): CsvRecord[] {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let recordLine = 1;

  const finishField = () => {
    fields.push(field);
    field = "";
    closedQuote = false;
  };
  const finishRecord = () => {
    finishField();
    if (fields.some((value) => value.trim() !== "")) {
      records.push({ rowNumber: recordLine, fields });
    }
    fields = [];
    recordLine = line + 1;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        field += character;
        if (character === "\n") line += 1;
      }
      continue;
    }

    if (character === ",") {
      finishField();
    } else if (character === "\n") {
      finishRecord();
      line += 1;
      recordLine = line;
    } else if (character === '"' && field === "" && !closedQuote) {
      quoted = true;
    } else if (closedQuote) {
      throw new CsvParseError("Unexpected character after a quoted field", line);
    } else {
      field += character;
    }
  }

  if (quoted) {
    throw new CsvParseError("Unclosed quoted field", recordLine);
  }
  if (field !== "" || fields.length > 0) {
    finishField();
    if (fields.some((value) => value.trim() !== "")) {
      records.push({ rowNumber: recordLine, fields });
    }
  }

  return records;
}

export function parseStaffImportCsv(input: string): {
  headers: string[];
  rows: CsvRecord[];
} {
  const records = parseCsv(input);
  const header = records.shift();
  if (!header) {
    throw new CsvParseError("CSV must include an email header", 1);
  }

  const headers = header.fields.map((value) => value.trim().toLowerCase());
  if (!headers.includes("email")) {
    throw new CsvParseError("CSV must include an email header", header.rowNumber);
  }
  const recognizedHeaders = headers.filter((value) =>
    ["email", "first_name", "last_name", "phone", "role"].includes(value),
  );
  if (new Set(recognizedHeaders).size !== recognizedHeaders.length) {
    throw new CsvParseError(
      "Import CSV headers must be unique",
      header.rowNumber,
    );
  }

  return { headers, rows: records };
}
