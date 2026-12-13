# Dots and Boxes

The pencil-and-paper game, with a person or an AI model in each seat. Play against models, or leave all the seats to models and watch them play each other. Every move a model makes comes with its reason, so you see how it thinks as well as what it does.

Open it: **Games → Dots and Boxes**, or <https://arnoldson.dev/LLM-PlayGround/#games/dots-and-boxes>.

## Before you start

You need an API key, loaded in the connection panel at the top. Any provider with chat models works. A seat played by a decision model needs OpenRouter or Requesty, the providers with a decisions endpoint.

## The rules

The **How to play · Privacy** box at the top of the game has the rules with a picture for each. It's open on your first visit and folded after; click it to read it again.

- The board is a grid of dots. On your turn you draw one line between two dots next to each other, across or down.
- A line that completes the fourth side of a box wins you that box, and you draw again. One line can complete two boxes. A line that completes no box ends your turn.
- When every line is drawn, the player with the most boxes wins. Equal counts share the win.

**Tip:** try not to draw a box's third side, or the next player simply closes it. Late in the game every line gives something away; then give away as few boxes as you can.

## Your first game

The game is ready to play when you open it: you (**Human**) against **Ada**, on a 3 × 3 board, and you move first. Ada starts on a cheap chat model we have tested, the first one on your key from the same list the tools use. The line above the board says who is playing; press **Start game** to start.

## Players and settings

The **⚙ Players and settings** bar sits under How to play. It starts folded, showing the players and the board size; click it to open it.

You set up a game here first, then press **Start game**. While a game is on the board, the players and settings are locked: the bar says **locked**, and its fields are greyed out. **Reset** ends the game and unlocks them (see [Playing](#playing)).

Players take turns in the order listed; the first one starts. Each player has a colour, a name and what plays it:

| Plays it | What it means |
| --- | --- |
| Person | You, or a friend at the same screen. You play by clicking a line on the board |
| Chat model | A chat model from your provider. Type or pick its id in the field next to it; click the field to see the loaded models. Beside it, **Reasoning** sets how much the model thinks before it answers (see below) |
| Decision model | A decision model, which gives a probability for every open line; the most likely one is played. Only on OpenRouter and Requesty |

- **To change the order**, drag a player's number up or down; the dotted grip beside it is the handle. With the keyboard, Tab to the number and press the up or down arrow. A player's play hints move with it.
- **+ Add player** adds a model player, up to ten; with ten, the button reads **10 players at most**. **×** removes one; a game needs at least two, so at two **×** is greyed out.
- A model player without a model on your provider gets a cheap tested chat model, a different one for each player where there are enough. Change it in its field like any other.
- With no Person among the players, the models play each other and you watch.
- Each player keeps its model per provider, so switching provider doesn't send one provider's model id to another.
- A game stays on the provider it started on, with the models, reasoning and play hints its players had when it started. If you switch provider during a game, it plays on there, and a note above the board says so. Reset sets up the next game on the provider you switched to.
- **Pause between model moves** is the one setting you can change during a game.

**Reasoning**, for a chat model player: **Model default** sends nothing, so the model thinks as much as it usually does. **Off**, **Low**, **Medium** and **High** ask it to think less or more. More reasoning is slower and costs more (a long think is where most of a game's cost goes); less can play worse.

- It works on OpenRouter, Requesty, LLM Gateway and Custom. On Anthropic it is greyed out: Anthropic's OpenAI-compatible endpoint ignores it.
- Not every model takes every level. A model that refuses one is asked again with its default, and its move is marked **reasoning refused**. The page remembers this for that model and level.
- A move made with a level is marked with it, such as **reasoning low**.

**Play hints**, for any model player: open **Play hints** under the player and write advice for its model, such as "Before you pick a line, look for boxes with three sides drawn." Only that player's model gets it, after the rules, every turn. The other players don't. During a game you can still open them to read them.

- The rules every model gets stay the same, with no advice on how to play, so a game compares models fairly. Hints are how you coach one model, try whether a hint helps, or give two players on the same model different advice.
- A player with hints shows **hints** under its name below the board (hover over it to read them), and in the settings bar.
- Every move made with hints is marked **hints**. Its **Sent** shows them, and **Export** keeps them with the move and the player.
- Hints belong to the player, not the model: they stay when you change its model, or switch it between chat and decision.

| Setting | What it does |
| --- | --- |
| Board | 2 × 2 boxes (quick) up to 6 × 6. 3 × 3 to start: 24 lines, so about 24 moves in all; 4 × 4 has 40 |
| Pause between model moves | So you can follow the game: none, 0.5, 1 (the default), 2 or 4 seconds |
| Max tokens per answer | Empty uses the provider's default. Reasoning models need room to think, so leave it empty unless answers run long |
| Temperature | Empty uses the model's default |

## Playing

- **Start game** starts a game with the players and board in the settings. The settings fold away and stay locked until you press Reset.
- During a game, and after it ends, the same button reads **Reset**. It ends the game, clears the board and unlocks the settings, so you can change them and press **Start game** again. While the game is still being played, it asks first; a model thinking about its answer is cancelled. Export a game before Reset to keep it.
- The buttons sit above the board, under the line that says whose turn it is.
- On your turn that line says so, and every open line shows as a dotted line in your colour. Hover over one to see it, and click it to draw it. With the keyboard, Tab to a line and press Enter.
- When you close a box, the line says which one and that you go again.
- **Undo** takes back your last move, for a misclick, and it is your turn again.
  - If a model is already thinking about its answer, that answer is cancelled. The provider may still charge for the part it wrote.
  - If models have moved since, their moves are taken back too, after a question saying how many. What they cost stays in the game's total.
  - Press it again to go back one more of your moves. With several people playing, it takes back the last move any of them made.
- While a model thinks, the **Thinking** box at the top of **Moves** shows it. The box is folded by default to one line: who is answering, what it is doing and the seconds so far.
  - Click the line to open the box. It shows what the model was sent (**Sent**, folded), then its reasoning and its answer as they arrive, scrolled to the newest text unless you scroll up to read.
  - Drag the box's bottom-right corner to make it taller or shorter.
  - The page remembers whether the box is open and how tall it is.
  - When the model has answered, its move goes into the list below, and the box waits for the next model. The list itself only changes when a move is made.
- The line above the board says what the model is doing: waiting for the model to start, reasoning, or writing its answer, with the seconds so far. If nothing new arrives for 15 seconds, it adds "nothing new for … s", so a stuck model looks different from a thinking one. **Stop** ends the wait.
- **Pause** stops after the move being made. **Stop** cancels the answer being written and pauses; **Continue** asks that player again.
- When paused, **One move** lets the next model make one move and pauses again, and **Continue** goes on.
- Under the board, each player's boxes, and what their model has cost in this game.
- Before a game, the board shows empty in the size you picked.
- **Export** saves the game as a JSON file (`dots-and-boxes-<date>-<time>.json`). It has the rules the models got, each player with the model and reasoning level it played with, and every move: who made it, the line, and for a model the game state it was sent, its play hints if it had any, its answer, its reason, its reasoning text, the time and the cost. The board is drawn in text at the end. Give it to a model to analyse a game, such as why a model kept giving boxes away. There is never a key in it.

## The moves

The **Moves** list beside the board shows every move, newest first: who made it, the line, any boxes it took, the model, the cost and how long it took. A fold you open stays open as new moves arrive, and if you have scrolled down to read an older move, it stays in place when a new one is added at the top.

- A model's **reason** for the move is shown under it.
- **Reasoning** (folded) is the model's own reasoning text, when the model and provider return it.
- A decision model's move shows its top choices with their percentages.
- **Sent and answered** (folded) shows exactly what the model got (the rules, its play hints if it had any, and the game state) and what it answered.
- Hover over a move to mark its line on the board.

Marks after a move:

- **asked twice**: the first answer couldn't be played and the model was asked again. Hover over the mark for what was wrong.
- **no schema**: the model refused structured output, so it was asked for its answer in words. The page remembers this per model and provider.
- **hints**: the model got play hints with this move. Hover over the mark to read them.

## When a model's answer can't be played

A model's answer can't be played when it isn't the expected JSON, has no move, or names a line that is already drawn or isn't on the board. The model is then told what was wrong and asked once more. If the second answer can't be played either, or the request fails (a wrong model id, a refused key, no credit), the game waits for you:

- **Try again** asks the same player again, with the same model. If it keeps failing, skip its turns, or Reset and give it another model.
- **Skip <name>'s turn** passes the turn to the next player. The skipped turn is in the moves list, and the models see it in the game state.
- **Its last answer** and **Its reasoning** (folded) show what the model wrote.

## What the models get

A model gets the whole game every turn, in a new request with no chat history:

- **The rules and its purpose:** it is a player in this game, playing to win. The rules also explain the notation.
- **The notation:** the dots are named like a chessboard, with the column letter and the row number, and row 1 at the top (`b3`). A line is the two dots it joins: `a1-b1` goes across, `a1-a2` goes down. A box is named by its top-left dot.
- **How lines and boxes fit together:** each line is a side of the one or two boxes next to it. A line across is the bottom of the box above it and the top of the box below it (b2-c2 is the bottom of box b1 and the top of box b2). A line down is the right side of the box to its left and the left side of the box to its right.
- **The board drawn as text:** + for dots, --- and | for the lines drawn, and in each box taken the letter of the player who took it, with a line saying whose letter is whose. Two players whose names start with the same letter get different letters (Ada A, Adam D); the board on the page uses the same letters.
- **The game state as JSON:** its own name, the players in turn order with their boxes, every move so far (who drew which line, and which boxes it took), and the lines still open.
- **Its play hints**, only if you wrote some for that player: after the rules, under "Play hints for you, from the person who set up this game".

The drawing and the JSON describe the same board: the drawing shows its shape, the JSON the exact lines. Nothing in the rules tells a model which lines give a box away or which moves are good; only play hints you write do, and only for that player. A chat model answers with a JSON object, its reason first and then its move. Where the model supports structured output, a schema holds it to that format and to the open lines.

## Good to know

- The game is saved in your browser. After a reload, or the next time you open it, it's where you left it, paused, so nothing is spent until you press **Continue** or make your move.
- The game also pauses when it's not on screen (you open another game, tool or tab on the page), so models don't play, and cost, unseen. The answer being written when you leave still arrives.
- Every model move is one request (two if the model is asked again). The state grows with the moves, so late moves cost a little more than early ones; on a 4 × 4 board the rules and the state together stay under about 1,500 tokens.
- **Answers are streamed**, so a slow model isn't cut off by a VPN or proxy that drops quiet connections.
