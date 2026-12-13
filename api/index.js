
function cleanHTML(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function getCells(row) {
  return [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
    .map(match => cleanHTML(match[1]));
}

function alexaResponse(text, endSession = true) {
  return {
    version: "1.0",
    response: {
      outputSpeech: {
        type: "PlainText",
        text
      },
      shouldEndSession: endSession
    }
  };
}

function parseArrivals(html) {
  const pageText = cleanHTML(html);

  const systemMatch = pageText.match(
    /Data del sistema:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/i
  );

  if (!systemMatch) {
    throw new Error("Ora del sistema non trovata nella pagina AMT");
  }

  const [, day, month, year, hour, minute, second] = systemMatch;

  const systemTime = new Date(
    Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute), Number(second)
  );

  const stopMatch = pageText.match(
    /Codice fermata:\s*\d+\s+(.+?)\s+Linea\s+Destinazione/i
  );

  const stopName = stopMatch ? stopMatch[1].trim() : "";
  const arrivals = [];

  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];

  for (const row of rows) {
    const cells = getCells(row[1]);

    if (cells.length < 4 || !/^\d{3}/.test(cells[0])) {
      continue;
    }

    const line = cells[0].trim();
    const destination = cells[1].trim();
    const arrivalTime = cells[2].trim();
    const previous = cells[3].trim();

    let minutes;

    if (/^ARR$/i.test(previous)) {
      minutes = 0;
    } else {
      const minuteMatch = previous.match(/^(\d+)\s*['’′]$/);

      if (minuteMatch) {
        minutes = Number(minuteMatch[1]);
      } else {
        const timeMatch = arrivalTime.match(
          /^(\d{1,2}):(\d{2}):(\d{2})$/
        );

        if (!timeMatch) continue;

        const arrival = new Date(systemTime);
        arrival.setHours(
          Number(timeMatch[1]),
          Number(timeMatch[2]),
          Number(timeMatch[3]),
          0
        );

        if (arrival < systemTime) {
          arrival.setDate(arrival.getDate() + 1);
        }

        minutes = Math.ceil((arrival - systemTime) / 60000);
      }
    }

    if (minutes >= 0 && minutes <= 30) {
      arrivals.push({ line, destination, minutes });
    }
  }

  return { stopName, systemTime, arrivals };
}

function formatTime(date) {
  return `alle ore ${date.getHours()} e ${String(date.getMinutes()).padStart(2, "0")}`;
}

function speakArrivals(data) {
  let speech = `Orari aggiornati ${formatTime(data.systemTime)}. `;

  if (data.stopName) {
    speech += `Fermata ${data.stopName}. `;
  }

  if (data.arrivals.length === 0) {
    return speech + "Non risultano autobus in arrivo nei prossimi 30 minuti.";
  }

  for (const bus of data.arrivals) {
    const isBarrato = bus.line.endsWith("/");
    const line = bus.line.replace(/\/$/, "").replace(/^0+/, "") || bus.line;
    speech += `La linea ${line}`;
    if (isBarrato) speech += " barrato";
    if (bus.minutes === 0) {
      speech += " è in arrivo. ";
    } else {
      speech += ` arriva tra ${bus.minutes} ${bus.minutes === 1 ? "minuto" : "minuti"}. `;
    }
  }

  return speech;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(200).send("Bus Genova attivo");
  }

  try {
    const body = req.body;

    if (!body || typeof body !== "object") {
      return res.status(400).json(
        alexaResponse("Richiesta non valida.")
      );
    }

    const requestType = body.request?.type;

    if (requestType === "LaunchRequest") {
      return res.status(200).json(
        alexaResponse("Certo, quale fermata ti interessa?", false)
      );
    }

    if (requestType === "IntentRequest") {
      const intent = body.request.intent;

      if (
        intent.name === "AMAZON.CancelIntent" ||
        intent.name === "AMAZON.StopIntent"
      ) {
        return res.status(200).json(alexaResponse("Arrivederci!"));
      }

      if (intent.name === "ChiediOrariIntent") {
        const rawStop = intent.slots?.numeroFermata?.value || "";

        if (!rawStop) {
          return res.status(200).json(
            alexaResponse("Certo, quale fermata ti interessa?", false)
          );
        }

        const digits = String(rawStop).replace(/\D/g, "");
        const stopNumber = digits.padStart(4, "0");

        if (!/^\d{4}$/.test(stopNumber)) {
          return res.status(200).json(
            alexaResponse("Non ho capito il numero della fermata. Puoi ripeterlo?")
          );
        }

        const url = `https://www.amt.genova.it/amt/servizi/simon.php?CodiceFermata=${stopNumber}`;
        const amtResponse = await fetch(url);

        if (!amtResponse.ok) {
          throw new Error("Il servizio AMT non risponde");
        }

        const html = await amtResponse.text();
        const data = parseArrivals(html);

        return res.status(200).json(
          alexaResponse(speakArrivals(data))
        );
      }
    }

    return res.status(200).json(
      alexaResponse("Non ho capito la richiesta. Puoi riprovare?")
    );

  } catch (error) {
    console.error("Errore Bus Genova:", error);

    return res.status(200).json(
      alexaResponse("Mi dispiace, al momento non riesco a leggere gli orari AMT. Riprova tra poco.")
    );
  }
}
