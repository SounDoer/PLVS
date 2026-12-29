//! Exercise the host's per-reader queues over loopback. The payload tests
//! framing and byte delivery, not the renderer, audio engine or Live dispatch.
use super::*;
use std::cell::Cell;

const BYTES: usize = 16 * 1024;

fn payload(id: u64, index: u64) -> String {
  let mut text = format!(r#"{{"client":{id},"index":{index},"data":""#);
  text.push_str(&"x".repeat(BYTES - text.len() - 2));
  text.push_str("\"}");
  text
}

fn offer(host: &Shared, client: &Session, index: u64) -> bool {
  let rev = client.display(host).revision;
  match host.publish(&rev, &[client.id], Some(payload(client.id, index))) {
    Some(Audience::Ready(ids)) if ids == [client.id] => true,
    Some(Audience::Partial { clients, deferred })
      if clients == [client.id] && deferred == clients =>
    {
      false
    }
    _ => panic!("lost the current reader"),
  }
}

async fn receive(client: &mut Session, index: u64) {
  timeout(IO, async {
    assert_eq!(client.stream.read_u32().await.unwrap() as usize, BYTES);
    let mut body = vec![0; BYTES];
    client.stream.read_exact(&mut body).await.unwrap();
    assert!(
      body == payload(client.id, index).as_bytes(),
      "stale or reordered frame"
    );
    client.report(json!({"count":1})).await;
  })
  .await
  .unwrap();
}

async fn update(host: &Shared, client: &mut Session, index: &mut u64) {
  assert!(offer(host, client, *index), "healthy reader backlogged");
  receive(client, *index).await;
  *index += 1;
}

fn cadence() -> tokio::time::Interval {
  let mut ticks = tokio::time::interval(Duration::from_millis(40));
  ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
  ticks
}

async fn transfer(from: &Shared, to: &Shared, remote: &Remote, mut client: Session) -> Session {
  let old = client.display(from);
  let stale = client.live(from, "clear").await;
  to.status("assign", Some(&edit(to, &old.generation)))
    .unwrap();
  assert!(from.status("claimLive", Some(&stale)).is_err());
  assert!(from
    .publish(&old.revision, &[client.id], Some("stale".into()))
    .is_none());
  assert_eq!(
    remote.handshake(endpoint(from), "", true).await.1["available"],
    false
  );
  drop(client);
  let mut next = remote.attach(to, endpoint(to), "").await;
  next.frame(to, 0).await;
  next.frame(to, 1).await;
  next
}

#[tokio::test]
async fn three_readers_keep_progress_during_congestion_and_transfer() {
  let seconds = std::env::var("PLVS_REMOTE_MULTI_SECONDS")
    .map(|v| v.parse::<u32>().unwrap())
    .unwrap_or(0);
  let duration = Duration::from_secs(seconds.into());
  let dir = tempfile::tempdir().unwrap();
  let (a, ta, ja) = workbench(dir.path(), "studio").await;
  let (b, tb, jb) = workbench(dir.path(), "office").await;
  let (_, mut steady) = pair(&a).await;
  let (_, mut slow) = pair(&a).await;
  let (remote, mut moving) = pair(&a).await;
  let done = Cell::new(false);
  let count = Cell::new(0u64);
  let start = Instant::now();
  let continuous = async {
    let mut ticks = cadence();
    let mut last = start;
    let mut max_gap = Duration::ZERO;
    let mut index = 0;
    while !done.get() {
      ticks.tick().await;
      update(&a, &mut steady, &mut index).await;
      count.set(index);
      let now = Instant::now();
      max_gap = max_gap.max(now - last);
      last = now;
    }
    max_gap
  };
  let exercise = async {
    let (mut rounds, mut delayed, mut mobile) = (0, 0, 0);
    loop {
      let cycle = Instant::now();
      overlapping_live(&a, &mut slow, &mut moving).await;
      // Stop reading and acknowledging. Wait until the host has filled its
      // in-flight window and bounded channel, then verify it defers more.
      let mut queued = 0;
      timeout(IO, async {
        loop {
          if offer(&a, &slow, delayed + queued) {
            queued += 1;
            assert!(queued <= 12);
          } else if queued == 12 {
            break;
          }
          tokio::task::yield_now().await;
        }
      })
      .await
      .unwrap();
      let before = count.get();
      let old = moving.display(&a);
      drop(moving);
      observe(&a, |s| {
        s.devices.iter().any(|d| {
          d.generation == old.generation && d.display.as_ref().is_none_or(|v| v.path.is_none())
        })
      })
      .await;
      moving = remote.attach(&a, endpoint(&a), "").await;
      assert_ne!(moving.display(&a).connection, old.connection);
      moving.frame(&a, 0).await;
      moving = transfer(&a, &b, &remote, moving).await;
      moving = transfer(&b, &a, &remote, moving).await;
      let hold = if seconds == 0 {
        Duration::from_millis(160)
      } else {
        Duration::from_secs(2)
      };
      let mut ticks = cadence();
      let blocked = Instant::now();
      while blocked.elapsed() < hold {
        ticks.tick().await;
        update(&a, &mut moving, &mut mobile).await;
      }
      assert!(count.get() > before, "congestion stalled another reader");
      assert!(!offer(&a, &slow, delayed + queued));
      for index in delayed..delayed + queued {
        receive(&mut slow, index).await;
      }
      delayed += queued;
      update(&a, &mut slow, &mut delayed).await;
      while start.elapsed() < duration && cycle.elapsed() < Duration::from_secs(30) {
        ticks.tick().await;
        tokio::join!(
          update(&a, &mut slow, &mut delayed),
          update(&a, &mut moving, &mut mobile)
        );
      }
      rounds += 1;
      if rounds % 10 == 0 {
        println!(
          "Round {rounds} at {:?}: [{}, {delayed}, {mobile}]",
          start.elapsed(),
          count.get()
        );
      }
      if start.elapsed() >= duration {
        done.set(true);
        break (rounds, delayed, mobile);
      }
    }
  };
  let (gap, (rounds, delayed, mobile)) = tokio::join!(continuous, exercise);
  let frames = count.get();
  println!("Remote trio: {rounds} rounds, [{frames}, {delayed}, {mobile}] x {BYTES} bytes in {:?}, longest steady gap {gap:?}", start.elapsed());
  assert!(gap < IO, "healthy reader stalled");
  drop((ta, tb));
  ja.await.unwrap();
  jb.await.unwrap();
}
