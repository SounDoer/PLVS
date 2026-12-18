//! Opt-in line transport for scripts/live-history-clients.mjs. Run as a child
//! test process so no app, persistent settings or audio device are involved.
use super::*;
use crate::engine::history_handoff::{start, Cursor, Sink};
use std::io::BufRead;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Arc;
use std::time::Duration;

const PAGE: usize = 32;

#[derive(Default, Clone)]
struct Cut {
  end: usize,
  series: Series,
}

impl Cut {
  fn start(&self) -> usize {
    self.end - self.series.times.len()
  }
}

// Only the test driver waits for the writer to reach a named boundary. The
// meter-side offer remains independent of publication and file reads.
struct Row {
  entry: SpectrumVisualEntry,
  gate: Option<Receiver<()>>,
  publish: bool,
}

struct Writer {
  file: Blocks,
  grid: Vec<f64>,
  cut: Cut,
  publish: SyncSender<Arc<Cut>>,
}

impl Sink<Row> for Writer {
  fn reset(&mut self, _: u64) {
    self.cut = Cut::default();
  }

  fn append(&mut self, at: Cursor, row: &Row) -> bool {
    if let Some(gate) = &row.gate {
      gate.recv_timeout(Duration::from_secs(10)).unwrap();
    }
    let i = self.cut.end;
    assert_eq!(at.sequence, i as u64 + 1);
    self
      .cut
      .series
      .append(&mut self.file, i as u64 * 40, &self.grid, &row.entry)
      .unwrap();
    self.cut.end += 1;
    if row.publish {
      self.publish.send(Arc::new(self.cut.clone())).unwrap();
    }
    true
  }

  fn gap(&mut self, first: u64, last: u64) {
    panic!("unexpected loss {first}..={last}")
  }
}

#[derive(Default)]
struct Client {
  frozen: Option<(usize, Arc<Cut>)>,
}

#[test]
#[ignore = "interactive replay transport driven by scripts/live-history-clients.mjs"]
fn live_history_clients() {
  let grid = crate::dsp::spectrum_band_centers(48_000.);
  let bands = grid.len();
  let file = Blocks::new();
  let reader = file.file.try_clone().unwrap();
  let (publish, pages) = sync_channel(1);
  let (mut producer, worker) = start(
    2048,
    2048 * bands * 8,
    Writer {
      file,
      grid,
      cut: Cut::default(),
      publish,
    },
  );
  let mut release: Option<SyncSender<()>> = None;
  let mut live = Arc::new(Cut::default());
  let mut clients = BTreeMap::<usize, Client>::new();
  let mut generation = 0;
  let mut serial = 0;
  let bounds = |cut: &Cut, generation: usize| json!({"generation":generation,"start":cut.start(),"end":cut.end});
  for line in io::stdin().lock().lines() {
    let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
    let number = |field: &str| request[field].as_u64().unwrap() as usize;
    let op = request["op"].as_str().unwrap();
    let result = match op {
      "append" | "stall" => {
        assert!(release.is_none());
        let mut gate = None;
        if op == "stall" {
          let (resume, wait) = sync_channel(0);
          release = Some(resume);
          gate = Some(wait);
        }
        let count = number("count");
        assert!((1..=2048).contains(&count));
        for offset in 0..count {
          let i = live.end + offset;
          assert!(producer.offer(bands * 8, || Row {
            entry: SpectrumVisualEntry {
              smooth_db: (0..bands).map(|b| -(((i + b) % 127) as f32)).collect(),
              smooth_db_b: (0..bands)
                .map(|b| -(((i + bands + b) % 127) as f32))
                .collect()
            },
            gate: gate.take(),
            publish: offset + 1 == count
          }));
        }
        if release.is_none() {
          live = pages.recv_timeout(Duration::from_secs(10)).unwrap();
        }
        bounds(&live, generation)
      }
      "resume" => {
        release.take().unwrap().send(()).unwrap();
        live = pages.recv_timeout(Duration::from_secs(10)).unwrap();
        bounds(&live, generation)
      }
      "clear" => {
        assert!(release.is_none());
        generation = producer.clear() as usize;
        live = Arc::new(Cut::default());
        for client in clients.values_mut() {
          client.frozen = None;
        }
        bounds(&live, generation)
      }
      "attach" => {
        serial += 1;
        clients.insert(serial, Client::default());
        json!({"id":serial,"bounds":bounds(&live,generation),"bands":bands})
      }
      "status" => {
        json!({"clients":clients.len(),"frozen":clients.values().filter(|c|c.frozen.is_some()).count()})
      }
      "detach" => {
        clients.remove(&number("id"));
        Value::Null
      }
      _ => {
        let client = clients.get_mut(&number("id")).unwrap();
        if number("generation") != generation {
          json!({"resync":bounds(&live,generation)})
        } else {
          match op {
            "freeze" => {
              serial += 1;
              client.frozen = Some((serial, live.clone()));
              json!({"token":serial,"bounds":bounds(&live,generation)})
            }
            "release" => {
              if client
                .frozen
                .as_ref()
                .is_some_and(|(token, _)| *token == number("token"))
              {
                client.frozen = None;
              }
              Value::Null
            }
            "read" => {
              let cut = match request["token"].as_u64() {
                None => Some(&live),
                Some(token) => client
                  .frozen
                  .as_ref()
                  .filter(|(id, _)| *id == token as usize)
                  .map(|(_, cut)| cut),
              };
              let start = number("start");
              let end = number("end");
              if let Some(cut) = cut.filter(|c| start >= c.start() && end <= c.end && start <= end)
              {
                let next = end.min(start + PAGE);
                let rows = cut
                  .series
                  .range(&reader, start - cut.start(), next - cut.start())
                  .unwrap();
                let timestamps: Vec<_> = cut
                  .series
                  .times
                  .range(start - cut.start()..next - cut.start())
                  .copied()
                  .collect();
                let peak = request["selected"].as_u64().map(|selected| {
                  let selected = selected as usize;
                  assert!((start..end).contains(&selected));
                  cut
                    .series
                    .peak_through(&reader, selected - cut.start() + 1)
                    .unwrap()
                });
                json!({"peak":peak,"timestamps":timestamps,"rows":rows,"start":start,"next":next,"bounds":bounds(cut,generation)})
              } else {
                json!({"resync":bounds(&live,generation)})
              }
            }
            _ => panic!("unexpected operation"),
          }
        }
      }
    };
    println!("REPLY {result}");
    io::stdout().flush().unwrap();
  }
  drop(producer);
  drop(release);
  worker.join().unwrap();
  assert!(clients.is_empty());
}
