package envfile

import (
	"encoding/json"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func TestParse(t *testing.T) {
	got := Parse("# x\r\nA=1\r\nexport B = two words # note\n\nC='a # b'\nD=\"x\\ny\"\nE=\nnonsense\nF=C:\\new\\certs\nG=`it's`\nA=3")
	want := map[string]string{
		"A": "3", "B": "two words", "C": "a # b", "D": "x\ny", "E": "", "F": `C:\new\certs`, "G": "it's",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q", got)
	}
}

// Postral writes the file and checks it with Node, so a difference between the
// two would start the application with other values than an admin has saved.
func TestParseReadsLikeNode(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	example, err := os.ReadFile("../../../apps/payment/postral.env.example")
	if err != nil {
		t.Fatal(err)
	}
	contents := []string{string(example)}
	pieces := []string{"A", "B", "=", "=", "=", "\n", "\n", "\n", "\r\n", " ", "\t", "#", "'", "\"", "`", "\\n", "\\", "export ", "x", "ş", "1", "$A"}
	random := rand.New(rand.NewSource(1))
	for range 60000 {
		content := ""
		for range 1 + random.Intn(14) {
			content += pieces[random.Intn(len(pieces))]
		}
		contents = append(contents, content)
	}
	input, _ := json.Marshal(contents)
	path := filepath.Join(t.TempDir(), "contents.json")
	if err := os.WriteFile(path, input, 0o600); err != nil {
		t.Fatal(err)
	}
	output, err := exec.Command(node, "-e",
		`const c=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));
		 process.stdout.write(JSON.stringify(c.map((x)=>require('util').parseEnv(x))))`, path).Output()
	if err != nil {
		t.Fatal(err)
	}
	var expected []map[string]string
	if err := json.Unmarshal(output, &expected); err != nil {
		t.Fatal(err)
	}
	failures := 0
	for i, content := range contents {
		if got := Parse(content); !reflect.DeepEqual(got, expected[i]) {
			t.Errorf("%q: got %q, node %q", content, got, expected[i])
			if failures++; failures > 8 {
				t.FailNow()
			}
		}
	}
}

// The same value is expected in env-file.spec.ts.
func TestDigest(t *testing.T) {
	got := Digest(Parse("# x\nB=ş 2\nA=\"1\""))
	if got != "5702ff6c24751b066e09814bf0903490e8b9a47338f3a900ee24ee8c3c00cf91" {
		t.Fatalf("got %s", got)
	}
}

func TestWriteKeepsTheModeAndStartsPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no modes on Windows")
	}
	path := filepath.Join(t.TempDir(), "postral.env")
	mode := func() os.FileMode {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		return info.Mode().Perm()
	}
	if err := Write(path, []byte("A=1")); err != nil || mode() != 0o600 {
		t.Fatal(err, mode())
	}
	os.Chmod(path, 0o640)
	if err := Write(path, []byte("A=2")); err != nil || mode() != 0o640 {
		t.Fatal(err, mode())
	}
	if content, _ := os.ReadFile(path); string(content) != "A=2" {
		t.Fatalf("%s", content)
	}
}

func TestCreateMakesSecretsAndKeepsAnExistingFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "postral.env")
	template := "../../../apps/payment/postral.env.example"
	if err := Create(template, path); err != nil {
		t.Fatal(err)
	}
	first, _ := os.ReadFile(path)
	values := Parse(string(first))
	if len(values["NX_SECRET_JWT"]) != 64 || len(values["NX_SECRET_PW"]) != 64 || values["NX_SECRET_JWT"] == values["NX_SECRET_PW"] {
		t.Fatalf("secrets %q and %q", values["NX_SECRET_JWT"], values["NX_SECRET_PW"])
	}
	if values["PORT"] != "3000" {
		t.Fatal("the other values are missing")
	}
	if Create(template, path) == nil {
		t.Fatal("replaced an existing file")
	}
	if second, _ := os.ReadFile(path); string(second) != string(first) {
		t.Fatal("changed an existing file")
	}
}
